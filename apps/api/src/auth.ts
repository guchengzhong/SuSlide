import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { DocumentError, tableIds, type Deck, type Dependency, type Operation } from '@mappt/document';
import { pool, type Actor } from './store.ts';
import type pg from 'pg';

export type DB = Pick<pg.PoolClient, 'query'>;
export const defaultWorkspaceId = 'workspace_local';
export const cookieName = 'mappt_session';
export const roleSchema = z.enum(['owner', 'editor', 'commenter', 'viewer']);
export const memberRoleSchema = z.enum(['editor', 'commenter', 'viewer']);
export type MemberRole = z.infer<typeof roleSchema>;
export const roleLabels: Record<MemberRole, string> = { owner: '所有者', editor: '编辑者', commenter: '评论者', viewer: '查看者' };
export type User = { id: string; username: string; name: string; defaultWorkspaceId: string };
export type Access = { user: User; actor: Actor; admin?: boolean; sessionHash?: string; agent?: { id: string; deckId?: string; slideIds: string[] | null; objectIds?: string[] | null; taskId?: string | null; reviewOnly?: boolean; legacy?: boolean } };
export type DeckAccess = { role: MemberRole; workspaceId: string; workspaceName: string; workspaceRole: MemberRole | null; canEdit: boolean; canComment: boolean; canManage: boolean; canCreate: boolean };
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const uid = (kind: string) => `${kind}_${randomBytes(12).toString('hex')}`;
const derive = promisify(scrypt);
export function matches(value: string, expected: string): boolean { const a = Buffer.from(value), b = Buffer.from(expected); return a.length === b.length && timingSafeEqual(a, b); }
export async function passwordHash(password: string): Promise<string> { const salt = randomBytes(16).toString('hex'); return `${salt}:${(await derive(password, salt, 64) as Buffer).toString('hex')}`; }
async function passwordMatches(password: string, stored: string): Promise<boolean> { const [salt, expected] = stored.split(':'); const value = await derive(password, salt, 64) as Buffer; return value.length === 64 && matches(value.toString('hex'), expected); }
const userRow = (row: any): User => ({ id: row.id, username: row.username, name: row.name, defaultWorkspaceId: row.default_workspace_id });
export async function initializeAuth() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users(id text PRIMARY KEY,username text UNIQUE NOT NULL,name text NOT NULL,password_hash text NOT NULL,default_workspace_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS workspaces(id text PRIMARY KEY,name text NOT NULL,owner_id text NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS workspace_members(workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,role text NOT NULL CHECK(role IN ('owner','editor','commenter','viewer')),PRIMARY KEY(workspace_id,user_id));
    CREATE TABLE IF NOT EXISTS user_sessions(token_hash text PRIMARY KEY,user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS workspace_invites(id text PRIMARY KEY,workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,role text NOT NULL CHECK(role IN ('editor','commenter','viewer')),token_hash text UNIQUE NOT NULL,created_by text NOT NULL REFERENCES users(id),expires_at timestamptz NOT NULL,accepted_by text REFERENCES users(id),revoked boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE decks ADD COLUMN IF NOT EXISTS workspace_id text REFERENCES workspaces(id);
    ALTER TABLE decks ADD COLUMN IF NOT EXISTS owner_id text REFERENCES users(id);
    ALTER TABLE assets ADD COLUMN IF NOT EXISTS workspace_id text REFERENCES workspaces(id);
    ALTER TABLE assets ADD COLUMN IF NOT EXISTS created_by text;
    ALTER TABLE assets ADD COLUMN IF NOT EXISTS deck_id text REFERENCES decks(id) ON DELETE SET NULL;
    CREATE TABLE IF NOT EXISTS deck_grants(deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,role text NOT NULL CHECK(role IN ('editor','commenter','viewer')),PRIMARY KEY(deck_id,user_id));
    CREATE TABLE IF NOT EXISTS agent_credentials(id text PRIMARY KEY,name text NOT NULL,token_hash text UNIQUE NOT NULL,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,created_by text NOT NULL REFERENCES users(id),slide_ids jsonb,revoked boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE agent_credentials ADD COLUMN IF NOT EXISTS object_ids jsonb;
    ALTER TABLE agent_credentials ADD COLUMN IF NOT EXISTS task_id text;
    ALTER TABLE agent_credentials ADD COLUMN IF NOT EXISTS execution_active boolean NOT NULL DEFAULT true;
    CREATE TABLE IF NOT EXISTS agent_connect_sessions(id text PRIMARY KEY,binding_code text UNIQUE NOT NULL,agent_name text NOT NULL,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,created_by text NOT NULL REFERENCES users(id),slide_ids jsonb,device_secret_hash text,status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','READY','CONNECTED','REJECTED','EXPIRED')),credential_id text REFERENCES agent_credentials(id) ON DELETE CASCADE,token text,expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS agent_connect_code ON agent_connect_sessions(binding_code);
    CREATE INDEX IF NOT EXISTS decks_workspace ON decks(workspace_id);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON user_sessions(expires_at);
  `);
  const password = process.env.MAPPT_OWNER_PASSWORD;
  if (!password) throw new Error('Run npm run setup to prepare private owner credentials');
  const exists = await pool.query("SELECT id FROM users WHERE id='local-editor'");
  if (!exists.rowCount) await pool.query('INSERT INTO users(id,username,name,password_hash,default_workspace_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', ['local-editor', 'local-owner', '本地用户', await passwordHash(password), defaultWorkspaceId]);
  await pool.query("INSERT INTO workspaces(id,name,owner_id) VALUES($1,'本地工作空间','local-editor') ON CONFLICT DO NOTHING", [defaultWorkspaceId]);
  await pool.query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,'local-editor','owner') ON CONFLICT DO NOTHING", [defaultWorkspaceId]);
  await pool.query("UPDATE decks SET workspace_id=$1,owner_id='local-editor' WHERE workspace_id IS NULL", [defaultWorkspaceId]);
  await pool.query('UPDATE assets SET workspace_id=$1 WHERE workspace_id IS NULL', [defaultWorkspaceId]);
}
async function transaction<T>(fn: (db: pg.PoolClient) => Promise<T>): Promise<T> { const db = await pool.connect(); try { await db.query('BEGIN'); const value = await fn(db); await db.query('COMMIT'); return value; } catch (e) { await db.query('ROLLBACK'); throw e; } finally { db.release(); } }
async function userById(id: string): Promise<User> { const { rows } = await pool.query('SELECT * FROM users WHERE id=$1', [id]); if (!rows[0]) throw new DocumentError(401, 'UNAUTHORIZED', '账号不存在'); return userRow(rows[0]); }
export async function tokenAccess(token: string): Promise<Access> {
  if (process.env.MAPPT_EDITOR_TOKEN && matches(token, process.env.MAPPT_EDITOR_TOKEN)) { const user = await userById('local-editor'); return { user, actor: { id: user.id, name: user.name, role: 'editor' }, admin: true }; }
  if (process.env.MAPPT_AGENT_TOKEN && matches(token, process.env.MAPPT_AGENT_TOKEN)) { const user = await userById('local-editor'); return { user, actor: { id: 'codex', name: 'Codex', role: 'agent' }, agent: { id: 'codex', legacy: true, slideIds: null } }; }
  const { rows } = await pool.query('SELECT a.*,u.id AS user_id,u.username,u.name AS user_name,u.default_workspace_id FROM agent_credentials a JOIN users u ON u.id=a.created_by WHERE a.token_hash=$1 AND NOT a.revoked AND a.execution_active', [hash(token)]);
  if (!rows[0]) throw new DocumentError(401, 'UNAUTHORIZED', '访问凭证无效或已撤销'); const a = rows[0];
  return { user: { id: a.user_id, username: a.username, name: a.user_name, defaultWorkspaceId: a.default_workspace_id }, actor: { id: a.id, name: a.name, role: 'agent' }, agent: { id: a.id, deckId: a.deck_id, slideIds: a.slide_ids, objectIds: a.object_ids, taskId: a.task_id } };
}
export async function sessionAccess(cookie: string | undefined): Promise<Access | null> {
  const token = cookie?.split(';').map(p => p.trim()).find(p => p.startsWith(cookieName + '='))?.slice(cookieName.length + 1); if (!token) return null;
  const tokenHash = hash(token), { rows } = await pool.query('SELECT u.* FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()', [tokenHash]);
  if (!rows[0]) return null; const user = userRow(rows[0]); return { user, sessionHash: tokenHash, actor: { id: user.id, name: user.name, role: 'editor' } };
}
export async function accessFromRequest(headers: { authorization?: string; cookie?: string }): Promise<Access> {
  if (headers.authorization?.startsWith('Bearer ')) return tokenAccess(headers.authorization.slice(7));
  const access = await sessionAccess(headers.cookie); if (!access) throw new DocumentError(401, 'UNAUTHORIZED', '请先登录'); return access;
}
export const canEdit = (role: MemberRole | null) => role === 'owner' || role === 'editor';
export const canComment = (role: MemberRole | null) => canEdit(role) || role === 'commenter';
export async function workspaceRole(db: DB, workspaceId: string, access: Access, lock = false): Promise<MemberRole | null> {
  const { rows } = await db.query(`SELECT w.owner_id,m.role FROM workspaces w LEFT JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=$2 WHERE w.id=$1${lock ? ' FOR SHARE OF w' : ''}`, [workspaceId, access.user.id]);
  return !rows[0] ? null : access.admin || rows[0].owner_id === access.user.id ? 'owner' : rows[0].role ?? null;
}
export async function assertWorkspace(db: DB, workspaceId: string, access: Access, capability: 'read' | 'edit' | 'manage', lock = false) {
  const role = await workspaceRole(db, workspaceId, access, lock);
  if (!role || capability === 'edit' && !canEdit(role) || capability === 'manage' && role !== 'owner') throw new DocumentError(403, 'FORBIDDEN', '没有此工作空间的相应权限');
  if (access.agent && (!access.agent.legacy || workspaceId !== defaultWorkspaceId)) throw new DocumentError(403, 'AGENT_SCOPE', 'Agent 凭证未授权此工作空间'); return role;
}
export async function deckAccess(db: DB, deckId: string, access: Access, lock = false): Promise<DeckAccess> {
  const { rows } = await db.query(`SELECT d.workspace_id,d.owner_id,w.owner_id AS workspace_owner,w.name,m.role AS workspace_role,g.role AS grant_role FROM decks d JOIN workspaces w ON w.id=d.workspace_id LEFT JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=$2 LEFT JOIN deck_grants g ON g.deck_id=d.id AND g.user_id=$2 WHERE d.id=$1${lock ? ' FOR SHARE OF w' : ''}`, [deckId, access.user.id]);
  if (!rows[0]) throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到这份文稿'); const r = rows[0];
  if (access.agent) {
    if (access.agent.legacy ? r.workspace_id !== defaultWorkspaceId : access.agent.deckId !== deckId) throw new DocumentError(403, 'AGENT_SCOPE', 'Agent 凭证未授权这份文稿');
    if (!access.agent.legacy) {
      const credential=(await db.query('SELECT execution_active FROM agent_credentials WHERE id=$1 AND NOT revoked',[access.agent.id])).rows[0];
      if(!credential)throw new DocumentError(403,'AGENT_REVOKED','Agent 授权已撤销');
      if(!credential.execution_active&&!access.agent.reviewOnly)throw new DocumentError(403,'AGENT_INACTIVE','任务已结束，执行凭证不能继续调用');
    }
  }
  const isOwner = access.admin || r.workspace_owner === access.user.id || r.owner_id === access.user.id && canEdit(r.workspace_role);
  const role: MemberRole | null = isOwner ? 'owner' : r.workspace_role ? r.grant_role ?? r.workspace_role : null;
  if (!role || access.agent && !canEdit(role)) throw new DocumentError(403, 'FORBIDDEN', '没有这份文稿的相应权限');
  const wr: MemberRole | null = access.admin || r.workspace_owner === access.user.id ? 'owner' : r.workspace_role;
  return { role, workspaceId: r.workspace_id, workspaceName: r.name, workspaceRole: wr, canEdit: canEdit(role), canComment: canComment(role), canManage: isOwner, canCreate: canEdit(wr) };
}
export async function assertDeck(db: DB, deckId: string, access: Access, capability: 'read' | 'edit' | 'comment' | 'manage', lock = false) {
  const value = await deckAccess(db, deckId, access, lock);
  if (capability === 'edit' && !value.canEdit || capability === 'comment' && !value.canComment || capability === 'manage' && !value.canManage) throw new DocumentError(403, 'FORBIDDEN', '当前身份没有此操作权限'); return value;
}
export function assertSlide(access: Access, slideId: string) { if (access.agent?.slideIds && !access.agent.slideIds.includes(slideId)) throw new DocumentError(403, 'AGENT_SCOPE', '此页面不在 Agent 授权范围内'); }
export function scopedDeck(deck: Deck, access: Access): Deck { return access.agent?.slideIds ? { ...deck, slides: deck.slides.filter(s => access.agent!.slideIds!.includes(s.id)) } : deck; }
export async function assertAgentOps(db: DB, deckId: string, access: Access, ops: Operation[], source?: Deck) {
  await assertDeck(db, deckId, access, 'edit', true);
  if(access.agent?.objectIds){
    const allowed=new Set(access.agent.objectIds),types=new Set(['setText','setRichText','setGeometry','setStyle','setImage','setConnector','setTableCell','setTableCells','setTableOptions','setTableGrid','insertTableRow','deleteTableRow','insertTableColumn','deleteTableColumn','setChartData','setChartSeries','setChartOptions']);
    for(const op of ops)if(!types.has(op.type)||!('objectId'in op)||!allowed.has(op.objectId))throw new DocumentError(403,'AGENT_OBJECT_SCOPE','本任务只允许修改所选对象的内容、样式、几何或数据');
  }
  if (access.agent?.slideIds) {
    const deck: Deck = source ?? (await db.query('SELECT state FROM decks WHERE id=$1', [deckId])).rows[0].state;
    const ids = (d: Deck) => new Set([d.id, ...d.slides.flatMap(s => [s.id, ...(s.groups ?? []).map(g => g.id), ...s.elements.flatMap(e => [e.id, ...(e.table ? tableIds(e.table).map(t => t.id) : []), ...(e.chart?.series.map(s => s.id) ?? [])])])]);
    const all = ids(deck), allowed = ids(scopedDeck(deck, access));
    const reference = (value: unknown) => { if (typeof value === 'string' && all.has(value) && !allowed.has(value)) throw new DocumentError(403, 'AGENT_SCOPE', '操作引用了未授权页面的对象'); };
    const inspect = (value: unknown, key = '') => {
      if (['id','objectId','objectIds','groupId','cellId','rowId','columnId','seriesId'].includes(key)) { if (Array.isArray(value)) value.forEach(reference); else reference(value); }
      if (key === 'slots' && value && typeof value === 'object') Object.values(value).forEach(reference);
      if (Array.isArray(value)) value.forEach(v => inspect(v)); else if (value && typeof value === 'object') Object.entries(value).forEach(([k,v]) => inspect(v,k));
    };
    for (const op of ops) { if (!('slideId' in op) || op.type === 'addSlide') throw new DocumentError(403, 'AGENT_SCOPE', '当前授权只允许修改指定页面'); assertSlide(access, op.slideId); inspect(op); }
  }
}
export function assertAgentReadSet(deck: Deck, access: Access, readSet: Dependency[]) {
  if (!access.agent?.slideIds) return;
  const ids = new Set([deck.id, ...scopedDeck(deck, access).slides.flatMap(s => [s.id, ...(s.groups ?? []).map(g => g.id), ...s.elements.flatMap(e => [e.id, ...(e.table ? tableIds(e.table).map(t => t.id) : []), ...(e.chart?.series.map(s => s.id) ?? [])])])]);
  if (readSet.some(d => !ids.has(d.targetId))) throw new DocumentError(403, 'AGENT_SCOPE', '依赖对象不在 Agent 授权范围内');
}
export async function proposalAgentAccess(db: DB, actor: Actor): Promise<Access | null> {
  if (actor.role !== 'agent') return null;
  if (actor.id === 'codex') { const user = await userById('local-editor'); return { user, actor, agent: { id: 'codex', legacy: true, slideIds: null } }; }
  const { rows } = await db.query('SELECT a.*,u.username,u.name AS user_name,u.default_workspace_id FROM agent_credentials a JOIN users u ON u.id=a.created_by WHERE a.id=$1 AND NOT a.revoked', [actor.id]);
  if (!rows[0]) throw new DocumentError(403, 'AGENT_REVOKED', '原 Agent 授权已撤销'); const a = rows[0]; return { user: { id: a.created_by, username: a.username, name: a.user_name, defaultWorkspaceId: a.default_workspace_id }, actor, agent: { id: a.id, deckId: a.deck_id, slideIds: a.slide_ids, objectIds:a.object_ids,taskId:a.task_id,reviewOnly:true } };
}
export async function assertAsset(db: DB, assetId: string, access: Access) {
  if (access.admin) return;
  const { rows } = await db.query(`SELECT workspace_id,created_by,deck_id FROM assets WHERE id=$1`, [assetId]); if (!rows[0]) throw new DocumentError(404, 'ASSET_NOT_FOUND', '图片不存在');
  if (access.agent?.legacy && rows[0].workspace_id === defaultWorkspaceId) { await assertWorkspace(db, defaultWorkspaceId, access, 'read'); return; }
  if (access.agent?.deckId === rows[0].deck_id && !access.agent?.slideIds) { await assertDeck(db, rows[0].deck_id, access, 'read'); return; }
  if (access.agent && rows[0].created_by === access.actor.id && rows[0].deck_id) { await assertDeck(db, rows[0].deck_id, access, 'read'); return; }
  if (!access.agent && await workspaceRole(db, rows[0].workspace_id, access)) return;
  const { rows: referenced } = await db.query(`SELECT deck_id,state FROM deck_versions WHERE state->'logo'->>'assetId'=$1 OR EXISTS(SELECT 1 FROM jsonb_array_elements(state->'slides') s,jsonb_array_elements(s->'elements') e WHERE e->>'assetId'=$1)`, [assetId]);
  for (const row of referenced) { try { await assertDeck(db, row.deck_id, access, 'read'); const d = scopedDeck(row.state, access); if (d.logo?.assetId === assetId || d.slides.some(s => s.elements.some(e => e.assetId === assetId))) return; } catch (e) { if (!(e instanceof DocumentError) || ![403,404].includes(e.status)) throw e; } }
  throw new DocumentError(403, 'FORBIDDEN', '没有此图片资源的访问权限');
}
export const accountSchema = z.object({ username: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_.-]{2,59}$/), name: z.string().trim().min(1).max(80), password: z.string().min(10).max(256) });
export async function registerAccount(input: z.infer<typeof accountSchema>) {
  const password = await passwordHash(input.password);
  return transaction(async db => {
    const id = uid('user'), workspaceId = uid('workspace');
    try { await db.query('INSERT INTO users(id,username,name,password_hash,default_workspace_id) VALUES($1,$2,$3,$4,$5)', [id, input.username, input.name, password, workspaceId]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new DocumentError(409, 'USERNAME_EXISTS', '此用户名已注册'); throw e; }
    await db.query('INSERT INTO workspaces(id,name,owner_id) VALUES($1,$2,$3)', [workspaceId, `${input.name}的工作空间`, id]);
    await db.query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'owner')", [workspaceId, id]);
    return { id, username: input.username, name: input.name, defaultWorkspaceId: workspaceId } satisfies User;
  });
}
export async function login(username: string, password: string): Promise<User> {
  const { rows } = await pool.query('SELECT * FROM users WHERE username=$1', [username]);
  // Use the same KDF for a missing account to avoid an inexpensive username probe.
  const fallback = '00000000000000000000000000000000:' + '0'.repeat(128), ok = await passwordMatches(password, rows[0]?.password_hash ?? fallback);
  if (!ok || !rows[0]) throw new DocumentError(401, 'LOGIN_FAILED', '用户名或密码不正确'); return userRow(rows[0]);
}
export async function createSession(user: User) { const token = randomBytes(32).toString('base64url'); await pool.query("INSERT INTO user_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '14 days')", [hash(token), user.id]); return token; }
export async function logout(access: Access) { if (access.sessionHash) await pool.query('DELETE FROM user_sessions WHERE token_hash=$1', [access.sessionHash]); }
export async function accessActive(access: Access) { if (access.sessionHash && !(await pool.query('SELECT token_hash FROM user_sessions WHERE token_hash=$1 AND expires_at>now()', [access.sessionHash])).rowCount) return false; return true; }
export async function profile(access: Access) {
  const { rows } = await pool.query('SELECT w.id,w.name,m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=$1 ORDER BY w.created_at,w.id', [access.user.id]);
  return { user: access.user, workspaces: rows as { id: string; name: string; role: MemberRole }[] };
}
export async function createWorkspace(access: Access, name: string) {
  if (access.agent) throw new DocumentError(403, 'FORBIDDEN', 'Agent 不能创建工作空间');
  return transaction(async db => { const id = uid('workspace'); await db.query('INSERT INTO workspaces(id,name,owner_id) VALUES($1,$2,$3)', [id, name, access.user.id]); await db.query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'owner')", [id, access.user.id]); return { id, name, role: 'owner' as const }; });
}
export async function workspaceMembers(workspaceId: string, access: Access) {
  await assertWorkspace(pool, workspaceId, access, 'read');
  const { rows } = await pool.query('SELECT u.id,u.username,u.name,m.role FROM workspace_members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 ORDER BY m.role,u.name,u.id', [workspaceId]); return rows;
}
export async function setWorkspaceMember(workspaceId: string, userId: string, role: Exclude<MemberRole, 'owner'> | null, access: Access) {
  return transaction(async db => {
    await db.query('SELECT id FROM workspaces WHERE id=$1 FOR UPDATE', [workspaceId]); await assertWorkspace(db, workspaceId, access, 'manage');
    const { rows } = await db.query('SELECT owner_id FROM workspaces WHERE id=$1', [workspaceId]); if (rows[0].owner_id === userId) throw new DocumentError(422, 'WORKSPACE_OWNER', '不能移除或降级工作空间所有者');
    if (role) { if (!(await db.query('UPDATE workspace_members SET role=$3 WHERE workspace_id=$1 AND user_id=$2 RETURNING user_id', [workspaceId, userId, role])).rowCount) throw new DocumentError(404, 'MEMBER_NOT_FOUND', '成员不存在'); }
    else { await db.query('DELETE FROM deck_grants WHERE user_id=$1 AND deck_id IN(SELECT id FROM decks WHERE workspace_id=$2)', [userId, workspaceId]); await db.query('DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [workspaceId, userId]); }
    await db.query("INSERT INTO events(deck_id,kind,actor,data) SELECT id,'access.changed',$2,$3::jsonb FROM decks WHERE workspace_id=$1", [workspaceId, access.actor, JSON.stringify({ workspaceId, userId })]);
    return { ok: true };
  });
}
export async function createInvite(workspaceId: string, role: Exclude<MemberRole, 'owner'>, access: Access) {
  return transaction(async db => { await assertWorkspace(db, workspaceId, access, 'manage', true); const id = uid('invite'), token = randomBytes(32).toString('base64url'), { rows } = await db.query("INSERT INTO workspace_invites(id,workspace_id,role,token_hash,created_by,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '7 days') RETURNING expires_at", [id, workspaceId, role, hash(token), access.user.id]); return { id, token, role, expiresAt: rows[0].expires_at.toISOString() }; });
}
export async function listInvites(workspaceId: string, access: Access) { await assertWorkspace(pool, workspaceId, access, 'manage'); const { rows } = await pool.query('SELECT id,role,expires_at AS "expiresAt",accepted_by AS "acceptedBy",revoked FROM workspace_invites WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 100', [workspaceId]); return rows; }
export async function revokeInvite(workspaceId: string, inviteId: string, access: Access) { return transaction(async db => { await assertWorkspace(db, workspaceId, access, 'manage', true); await db.query('UPDATE workspace_invites SET revoked=true WHERE id=$1 AND workspace_id=$2', [inviteId, workspaceId]); return { ok: true }; }); }
export async function acceptInvite(token: string, access: Access) {
  return transaction(async db => {
    const { rows: first } = await db.query('SELECT workspace_id FROM workspace_invites WHERE token_hash=$1', [hash(token)]); if (!first[0]) throw new DocumentError(410, 'INVITE_UNAVAILABLE', '邀请无效或已失效');
    await db.query('SELECT id FROM workspaces WHERE id=$1 FOR UPDATE', [first[0].workspace_id]);
    const { rows } = await db.query('SELECT * FROM workspace_invites WHERE token_hash=$1 FOR UPDATE', [hash(token)]), invite = rows[0];
    if (invite.revoked || new Date(invite.expires_at).getTime() <= Date.now() || invite.accepted_by && invite.accepted_by !== access.user.id) throw new DocumentError(410, 'INVITE_UNAVAILABLE', '邀请已使用、撤销或过期');
    await db.query('INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [invite.workspace_id, access.user.id, invite.role]);
    await db.query('UPDATE workspace_invites SET accepted_by=$2 WHERE id=$1', [invite.id, access.user.id]); return { workspaceId: invite.workspace_id };
  });
}
export async function deckMembers(deckId: string, access: Access) {
  const permissions = await assertDeck(pool, deckId, access, 'read');
  const { rows } = await pool.query('SELECT u.id,u.username,u.name,m.role AS "workspaceRole",g.role AS "documentRole",d.owner_id=u.id AS "documentOwner" FROM decks d JOIN workspace_members m ON m.workspace_id=d.workspace_id JOIN users u ON u.id=m.user_id LEFT JOIN deck_grants g ON g.deck_id=d.id AND g.user_id=m.user_id WHERE d.id=$1 ORDER BY u.name,u.id', [deckId]);
  return { access: permissions, members: rows };
}
export async function setDeckMember(deckId: string, userId: string, role: Exclude<MemberRole, 'owner'> | null, access: Access) {
  return transaction(async db => { const p = await assertDeck(db, deckId, access, 'manage', true);
    const { rows } = await db.query('SELECT d.owner_id,w.owner_id AS workspace_owner FROM decks d JOIN workspaces w ON w.id=d.workspace_id WHERE d.id=$1', [deckId]);
    if ([rows[0].owner_id, rows[0].workspace_owner].includes(userId)) throw new DocumentError(422, 'DOCUMENT_OWNER', '不能降级文稿或工作空间所有者');
    if (!(await db.query('SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [p.workspaceId, userId])).rowCount) throw new DocumentError(422, 'NOT_WORKSPACE_MEMBER', '请先邀请该账号加入工作空间');
    if (role) await db.query('INSERT INTO deck_grants(deck_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT(deck_id,user_id) DO UPDATE SET role=excluded.role', [deckId, userId, role]); else await db.query('DELETE FROM deck_grants WHERE deck_id=$1 AND user_id=$2', [deckId, userId]);
    await db.query("INSERT INTO events(deck_id,kind,actor,data) VALUES($1,'access.changed',$2,$3)", [deckId, access.actor, { userId }]); return { ok: true }; });
}
export async function listAgents(deckId: string, access: Access) { await assertDeck(pool, deckId, access, 'edit'); const { rows } = await pool.query('SELECT id,name,created_by AS "createdBy",slide_ids AS "slideIds",revoked,execution_active AS "executionActive",created_at AS "createdAt" FROM agent_credentials WHERE deck_id=$1 ORDER BY created_at DESC', [deckId]); return rows; }
export async function createAgent(deckId: string, name: string, slideIds: string[] | null, access: Access) {
  return transaction(async db => { await assertDeck(db, deckId, access, 'edit', true); if (access.agent) throw new DocumentError(403, 'FORBIDDEN', 'Agent 不能再创建凭证');
    if (slideIds) { const { rows } = await db.query('SELECT state FROM decks WHERE id=$1', [deckId]); if (!slideIds.length || slideIds.some(id => !rows[0].state.slides.some((s: any) => s.id === id))) throw new DocumentError(422, 'INVALID_AGENT_PAGES', '授权页面必须属于当前文稿'); }
    const id = uid('agent'), token = randomBytes(32).toString('base64url'); await db.query('INSERT INTO agent_credentials(id,name,token_hash,deck_id,created_by,slide_ids) VALUES($1,$2,$3,$4,$5,$6)', [id, name, hash(token), deckId, access.user.id, slideIds ? JSON.stringify([...new Set(slideIds)]) : null]); return { id, name, token, deckId, slideIds }; });
}
export async function revokeAgent(deckId: string, id: string, access: Access) { return transaction(async db => { const p = await assertDeck(db, deckId, access, 'edit', true); const { rows } = await db.query('SELECT created_by FROM agent_credentials WHERE id=$1 AND deck_id=$2', [id, deckId]); if (!rows[0] || !p.canManage && rows[0].created_by !== access.user.id) throw new DocumentError(403, 'FORBIDDEN', '只能撤销自己创建的 Agent 或由文稿所有者管理'); await db.query('UPDATE agent_credentials SET revoked=true WHERE id=$1', [id]); return { ok: true }; }); }

export type ConnectSessionSummary = { id: string; bindingCode: string; agentName: string; deckId: string; deckTitle: string; status: 'PENDING' | 'READY' | 'CONNECTED' | 'REJECTED' | 'EXPIRED'; slideIds: string[] | null; expiresAt: string; token?: string; mcpUrl: string };

function generateBindingCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

export async function initConnectSession(deckId: string, agentName: string, deviceSecret: string, slideIds: string[] | null, access?: Access): Promise<ConnectSessionSummary> {
  return transaction(async db => {
    const { rows: deckRows } = await db.query("SELECT id, state->>'title' AS title, owner_id, state FROM decks WHERE id=$1", [deckId]);
    if (!deckRows[0]) throw new DocumentError(404, 'DECK_NOT_FOUND', '文稿不存在');
    if (access) {
      await assertDeck(db, deckId, access, 'edit');
    }
    if (slideIds) {
      if (!slideIds.length || slideIds.some(id => !deckRows[0].state.slides.some((s: any) => s.id === id))) {
        throw new DocumentError(422, 'INVALID_AGENT_PAGES', '授权页面必须属于当前文稿');
      }
    }
    const id = uid('conn');
    let bindingCode = generateBindingCode();
    for (let attempts = 0; attempts < 5; attempts++) {
      const exists = (await db.query('SELECT id FROM agent_connect_sessions WHERE binding_code=$1 AND status=\'PENDING\' AND expires_at > now()', [bindingCode])).rowCount;
      if (!exists) break;
      bindingCode = generateBindingCode();
    }
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const createdBy = access?.user?.id ?? deckRows[0].owner_id;
    await db.query(`
      INSERT INTO agent_connect_sessions(id, binding_code, agent_name, deck_id, created_by, slide_ids, device_secret_hash, status, expires_at)
      VALUES($1, $2, $3, $4, $5, $6, $7, 'PENDING', $8)
    `, [id, bindingCode, agentName, deckId, createdBy, slideIds ? JSON.stringify(slideIds) : null, hash(deviceSecret), expiresAt]);

    return {
      id,
      bindingCode,
      agentName,
      deckId,
      deckTitle: deckRows[0].title,
      status: 'PENDING',
      slideIds,
      expiresAt,
      mcpUrl: `http://127.0.0.1:${process.env.API_PORT ?? 3001}/mcp`
    };
  });
}

export async function inspectConnectSession(code: string, access: Access): Promise<ConnectSessionSummary> {
  const normCode = code.trim().toUpperCase();
  const { rows } = await pool.query(`
    SELECT s.*, d.state->>'title' as deck_title
    FROM agent_connect_sessions s
    JOIN decks d ON d.id = s.deck_id
    WHERE s.binding_code = $1
  `, [normCode]);
  if (!rows[0]) throw new DocumentError(404, 'CONNECT_NOT_FOUND', '未找到对应连接请求或已失效');
  const row = rows[0];
  if (row.status === 'PENDING' && new Date(row.expires_at).getTime() <= Date.now()) {
    await pool.query('UPDATE agent_connect_sessions SET status=\'EXPIRED\' WHERE id=$1', [row.id]);
    row.status = 'EXPIRED';
  }
  return {
    id: row.id,
    bindingCode: row.binding_code,
    agentName: row.agent_name,
    deckId: row.deck_id,
    deckTitle: row.deck_title,
    status: row.status,
    slideIds: row.slide_ids,
    expiresAt: row.expires_at,
    mcpUrl: `http://127.0.0.1:${process.env.API_PORT ?? 3001}/mcp`
  };
}

export async function approveConnectSession(code: string, slideIds: string[] | null | undefined, access: Access): Promise<ConnectSessionSummary> {
  return transaction(async db => {
    const normCode = code.trim().toUpperCase();
    const { rows } = await db.query("SELECT s.*, d.state->>'title' as deck_title FROM agent_connect_sessions s JOIN decks d ON d.id=s.deck_id WHERE s.binding_code=$1 FOR UPDATE", [normCode]);
    if (!rows[0]) throw new DocumentError(404, 'CONNECT_NOT_FOUND', '未找到对应连接请求');
    const s = rows[0];
    if (s.status !== 'PENDING' || new Date(s.expires_at).getTime() <= Date.now()) {
      throw new DocumentError(400, 'CONNECT_INVALID', '绑定请求已失效或已被处理');
    }
    await assertDeck(db, s.deck_id, access, 'edit', true);

    const effectiveSlides = slideIds !== undefined ? slideIds : s.slide_ids;
    if (effectiveSlides) {
      const { rows: deckRows } = await db.query('SELECT state FROM decks WHERE id=$1', [s.deck_id]);
      if (!effectiveSlides.length || effectiveSlides.some((id: string) => !deckRows[0].state.slides.some((sl: any) => sl.id === id))) {
        throw new DocumentError(422, 'INVALID_AGENT_PAGES', '授权页面必须属于当前文稿');
      }
    }

    const agentId = uid('agent'), rawToken = randomBytes(32).toString('base64url');
    await db.query(`
      INSERT INTO agent_credentials(id, name, token_hash, deck_id, created_by, slide_ids)
      VALUES($1, $2, $3, $4, $5, $6)
    `, [agentId, s.agent_name, hash(rawToken), s.deck_id, access.user.id, effectiveSlides ? JSON.stringify([...new Set(effectiveSlides)]) : null]);

    await db.query(`
      UPDATE agent_connect_sessions
      SET status='READY', credential_id=$1, token=$2, slide_ids=$3
      WHERE id=$4
    `, [agentId, rawToken, effectiveSlides ? JSON.stringify([...new Set(effectiveSlides)]) : null, s.id]);

    await db.query("INSERT INTO events(deck_id,kind,actor,data) VALUES($1,'agent.connected',$2,$3)", [
      s.deck_id,
      access.actor,
      { agentId, agentName: s.agent_name, bindingCode: s.binding_code }
    ]);

    return {
      id: s.id,
      bindingCode: s.binding_code,
      agentName: s.agent_name,
      deckId: s.deck_id,
      deckTitle: s.deck_title,
      status: 'READY',
      slideIds: effectiveSlides,
      expiresAt: s.expires_at,
      mcpUrl: `http://127.0.0.1:${process.env.API_PORT ?? 3001}/mcp`
    };
  });
}

export async function claimConnectSession(sessionId: string, deviceSecret: string): Promise<{ status: string; token?: string; mcpUrl?: string; agentName?: string; deckId?: string; slideIds?: string[] | null }> {
  return transaction(async db => {
    const { rows } = await db.query('SELECT * FROM agent_connect_sessions WHERE id=$1 FOR UPDATE', [sessionId]);
    if (!rows[0]) throw new DocumentError(404, 'CONNECT_NOT_FOUND', '连接会话不存在');
    const s = rows[0];
    if (s.device_secret_hash && !matches(hash(deviceSecret), s.device_secret_hash)) {
      throw new DocumentError(403, 'FORBIDDEN', '设备密钥不匹配');
    }
    if (new Date(s.expires_at).getTime() <= Date.now()) {
      await db.query('UPDATE agent_connect_sessions SET status=\'EXPIRED\' WHERE id=$1', [sessionId]);
      return { status: 'EXPIRED' };
    }
    if (s.status === 'READY') {
      await db.query('UPDATE agent_connect_sessions SET status=\'CONNECTED\' WHERE id=$1', [sessionId]);
      return {
        status: 'CONNECTED',
        token: s.token,
        mcpUrl: `http://127.0.0.1:${process.env.API_PORT ?? 3001}/mcp`,
        agentName: s.agent_name,
        deckId: s.deck_id,
        slideIds: s.slide_ids
      };
    }
    return { status: s.status };
  });
}
