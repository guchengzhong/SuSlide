import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import {
  applyBatch,
  dependenciesFor,
  DocumentError,
  idSchema,
  resolvedSlide,
  tableIds,
  type Connector,
  type Deck,
  type Dependency,
  type Element,
  type ElementInput,
  type Geometry,
  type Operation,
} from '@suslide/document';
import { pool, transaction, type Actor } from './store.ts';
import type pg from 'pg';

export type DB = Pick<pg.PoolClient, 'query'>;
export const defaultWorkspaceId = 'workspace_local';
export const cookieName = 'mappt_session';
export const roleSchema = z.enum(['owner', 'editor', 'commenter', 'viewer']);
export const memberRoleSchema = z.enum(['editor', 'commenter', 'viewer']);
export type MemberRole = z.infer<typeof roleSchema>;
export const roleLabels: Record<MemberRole, string> = { owner: '所有者', editor: '编辑者', commenter: '评论者', viewer: '查看者' };
export type User = { id: string; username: string; name: string; defaultWorkspaceId: string };
export type RestructureBounds = { x: number; y: number; width: number; height: number };
export type RestructureScope = {
  slideId: string;
  objectIds: string[];
  externalObjectIds: string[];
  bounds: RestructureBounds;
  deckRevision: number;
  slideVersion: number;
  elementVersions: Record<string, number>;
  groupVersions: Record<string, number>;
};
export type Access = { user: User; actor: Actor; admin?: boolean; sessionHash?: string; agent?: { id: string; deckId?: string; slideIds: string[] | null; objectIds?: string[] | null; restructureScope?: RestructureScope | null; taskId?: string | null; reviewOnly?: boolean; legacy?: boolean } };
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
    ALTER TABLE agent_credentials ADD COLUMN IF NOT EXISTS restructure_scope jsonb;
    ALTER TABLE agent_credentials ADD COLUMN IF NOT EXISTS task_id text;
    ALTER TABLE agent_credentials ADD COLUMN IF NOT EXISTS execution_active boolean NOT NULL DEFAULT true;
    ALTER TABLE agent_credentials ADD COLUMN IF NOT EXISTS credential_kind text NOT NULL DEFAULT 'mcp';
    ALTER TABLE agent_credentials ADD COLUMN IF NOT EXISTS cli text;
    ALTER TABLE agent_credentials ADD COLUMN IF NOT EXISTS session_hash text;
    ALTER TABLE agent_credentials ADD COLUMN IF NOT EXISTS session_mode text;
    ALTER TABLE agent_credentials ADD COLUMN IF NOT EXISTS bound_thread_id text;
    CREATE TABLE IF NOT EXISTS agent_connect_sessions(id text PRIMARY KEY,binding_code text UNIQUE NOT NULL,agent_name text NOT NULL,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,created_by text NOT NULL REFERENCES users(id),slide_ids jsonb,device_secret_hash text,status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','READY','CONNECTED','REJECTED','EXPIRED')),credential_id text REFERENCES agent_credentials(id) ON DELETE CASCADE,token text,expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE agent_connect_sessions ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'mcp';
    ALTER TABLE agent_connect_sessions ADD COLUMN IF NOT EXISTS cli text;
    ALTER TABLE agent_connect_sessions ADD COLUMN IF NOT EXISTS ticket_id text;
    ALTER TABLE agent_connect_sessions ADD COLUMN IF NOT EXISTS initiator_session_hash text;
    ALTER TABLE agent_connect_sessions ADD COLUMN IF NOT EXISTS session_mode text;
    CREATE UNIQUE INDEX IF NOT EXISTS agent_connect_sessions_ticket_unique ON agent_connect_sessions(ticket_id) WHERE ticket_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS agent_connect_tickets(
      id text PRIMARY KEY,
      ticket_hash text UNIQUE NOT NULL,
      deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
      created_by text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_hash text NOT NULL,
      status text NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','pending','ready','connected','expired','cancelled')),
      session_id text UNIQUE REFERENCES agent_connect_sessions(id) ON DELETE SET NULL,
      expires_at timestamptz NOT NULL,
      claimed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS agent_connect_tickets_deck_user ON agent_connect_tickets(deck_id, created_by, created_at DESC);
    CREATE INDEX IF NOT EXISTS agent_connect_code ON agent_connect_sessions(binding_code);
    CREATE INDEX IF NOT EXISTS decks_workspace ON decks(workspace_id);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON user_sessions(expires_at);
  `);
  const password = process.env.SUSLIDE_OWNER_PASSWORD ?? process.env.MAPPT_OWNER_PASSWORD;
  if (!password) throw new Error('Run npm run setup to prepare private owner credentials');
  const exists = await pool.query("SELECT id FROM users WHERE id='local-editor'");
  if (!exists.rowCount) await pool.query('INSERT INTO users(id,username,name,password_hash,default_workspace_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', ['local-editor', 'local-owner', '本地用户', await passwordHash(password), defaultWorkspaceId]);
  await pool.query("INSERT INTO workspaces(id,name,owner_id) VALUES($1,'本地工作空间','local-editor') ON CONFLICT DO NOTHING", [defaultWorkspaceId]);
  await pool.query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,'local-editor','owner') ON CONFLICT DO NOTHING", [defaultWorkspaceId]);
  await pool.query("UPDATE decks SET workspace_id=$1,owner_id='local-editor' WHERE workspace_id IS NULL", [defaultWorkspaceId]);
  await pool.query('UPDATE assets SET workspace_id=$1 WHERE workspace_id IS NULL', [defaultWorkspaceId]);
}
export async function userById(id: string, db: DB = pool): Promise<User> { const { rows } = await db.query('SELECT * FROM users WHERE id=$1', [id]); if (!rows[0]) throw new DocumentError(401, 'UNAUTHORIZED', '账号不存在'); return userRow(rows[0]); }
const restructureScopeSchema = z.object({
  slideId: idSchema,
  objectIds: z.array(idSchema).min(1).max(100),
  externalObjectIds: z.array(idSchema).max(500).default([]),
  bounds: z.object({
    x: z.number().finite().min(0).max(1280),
    y: z.number().finite().min(0).max(720),
    width: z.number().finite().min(1).max(1280),
    height: z.number().finite().min(1).max(720),
  }),
  deckRevision: z.number().int().positive(),
  slideVersion: z.number().int().positive(),
  elementVersions: z.record(idSchema, z.number().int().positive()),
  groupVersions: z.record(idSchema, z.number().int().positive()).default({}),
});

function parseStoredRestructureScope(raw: unknown): RestructureScope | null {
  if (raw === null || raw === undefined) return null;
  const parsed = restructureScopeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '选区重构授权元数据无效或已损坏');
  }
  return parsed.data;
}

export type ConnectPurpose = 'mcp' | 'worker';
export type WorkerCli = 'codex' | 'opencode' | 'agy';
export type WorkerSessionMode = 'direct';
export type ConnectTicketStatus = 'waiting' | 'pending' | 'ready' | 'connected' | 'expired' | 'cancelled';

type ExternalLifecycleHooks = {
  onWorkerApproved?: (
    db: DB,
    info: { workerId: string; deckId: string; userId: string; cli: WorkerCli; sessionMode?: WorkerSessionMode },
  ) => Promise<void>;
  onAgentRevoked?: (db: DB, deckId: string, agentId: string) => Promise<void>;
  onSessionLogout?: (db: DB, userId: string, sessionHash: string) => Promise<void>;
  onUserDeckRoleChanged?: (db: DB, deckId: string, userId: string) => Promise<void>;
  onExpiredExternalTurnDetected?: (deckId: string) => Promise<void>;
};

let externalHooks: ExternalLifecycleHooks = {};
export function registerExternalLifecycleHooks(hooks: ExternalLifecycleHooks) {
  externalHooks = hooks;
}

async function verifyAgentExecutionContext(
  db: DB,
  agentRow: {
    id: string;
    deck_id: string | null;
    created_by: string;
    task_id: string | null;
    session_hash?: string | null;
  },
): Promise<{ ok: true } | { ok: false; reason: 'SESSION_EXPIRED' | 'LEASE_EXPIRED'; deckId?: string }> {
  if (agentRow.session_hash) {
    const activeOwnSession = await db.query(
      'SELECT 1 FROM user_sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at > now()',
      [agentRow.session_hash, agentRow.created_by],
    );
    if (!activeOwnSession.rowCount) {
      return { ok: false, reason: 'SESSION_EXPIRED', ...(agentRow.deck_id ? { deckId: agentRow.deck_id } : {}) };
    }
  }
  if (!agentRow.task_id) {
    return { ok: true };
  }
  const taskMeta = (
    await db.query<{
      agent_id: string;
      deck_id: string;
      exec_kind: string | null;
      task_status: string | null;
    }>(
      "SELECT agent_id, deck_id, record->>'execution' AS exec_kind, record->>'status' AS task_status FROM agent_tasks WHERE id=$1",
      [agentRow.task_id],
    )
  ).rows[0];
  if (!taskMeta || taskMeta.exec_kind !== 'external') {
    return { ok: true };
  }
  if (taskMeta.agent_id !== agentRow.id || taskMeta.task_status !== 'running') {
    return { ok: false, reason: 'LEASE_EXPIRED', deckId: taskMeta.deck_id };
  }
  const leaseCheck = (
    await db.query<{ session_expired: boolean }>(
      `SELECT
         w.session_hash IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM user_sessions s
           WHERE s.token_hash = w.session_hash
             AND s.user_id = w.created_by
             AND s.expires_at > now()
         ) AS session_expired
       FROM agent_task_leases l
       JOIN agent_credentials w ON w.id = l.worker_id
       WHERE l.task_id = $1
         AND l.task_agent_id = $2
         AND l.deck_id = $3
         AND l.status = 'active'
         AND l.lease_expires_at > now()
         AND l.deadline_at > now()
         AND w.credential_kind = 'worker'
         AND NOT w.revoked
         AND w.execution_active
         AND w.deck_id = $3
         AND (w.created_by = $4 OR (
           w.session_mode='direct' AND w.session_hash IS NOT NULL
           AND EXISTS (SELECT 1 FROM agent_tasks t WHERE t.id=l.task_id AND t.created_by=$4 AND (t.worker_id IS NULL OR t.worker_id=w.id))
           AND EXISTS (
             SELECT 1 FROM decks d JOIN workspaces ws ON ws.id=d.workspace_id
             LEFT JOIN workspace_members m ON m.workspace_id=ws.id AND m.user_id=w.created_by
             LEFT JOIN deck_grants g ON g.deck_id=d.id AND g.user_id=w.created_by
             WHERE d.id=l.deck_id AND (ws.owner_id=w.created_by OR
               (m.role IS NOT NULL AND (COALESCE(g.role,m.role) IN ('owner','editor') OR
                 (d.owner_id=w.created_by AND m.role IN ('owner','editor')))))
           )
         ))
       LIMIT 1`,
      [agentRow.task_id, agentRow.id, taskMeta.deck_id, agentRow.created_by],
    )
  ).rows[0];
  if (!leaseCheck) {
    return { ok: false, reason: 'LEASE_EXPIRED', deckId: taskMeta.deck_id };
  }
  if (leaseCheck.session_expired) {
    return { ok: false, reason: 'SESSION_EXPIRED', deckId: taskMeta.deck_id };
  }
  return { ok: true };
}

export async function tokenAccess(token: string): Promise<Access> {
  const editorSecret = process.env.SUSLIDE_EDITOR_TOKEN ?? process.env.MAPPT_EDITOR_TOKEN;
  if (editorSecret && matches(token, editorSecret)) { const user = await userById('local-editor'); return { user, actor: { id: user.id, name: user.name, role: 'editor' }, admin: true }; }
  const agentSecret = process.env.SUSLIDE_AGENT_TOKEN ?? process.env.MAPPT_AGENT_TOKEN;
  if (agentSecret && matches(token, agentSecret)) { const user = await userById('local-editor'); return { user, actor: { id: 'codex', name: 'Codex', role: 'agent' }, agent: { id: 'codex', legacy: true, slideIds: null } }; }
  const { rows } = await pool.query('SELECT a.*,u.id AS user_id,u.username,u.name AS user_name,u.default_workspace_id FROM agent_credentials a JOIN users u ON u.id=a.created_by WHERE a.token_hash=$1 AND NOT a.revoked AND a.execution_active', [hash(token)]);
  if (!rows[0]) throw new DocumentError(401, 'UNAUTHORIZED', '访问凭证无效或已撤销'); const a = rows[0];
  if (a.credential_kind === 'worker') {
    throw new DocumentError(403, 'WORKER_TOKEN_FORBIDDEN', 'Worker 接单凭证不能直接访问 MCP 或编辑文稿接口');
  }
  const execCheck = await verifyAgentExecutionContext(pool, a);
  if (!execCheck.ok) {
    if (execCheck.deckId && externalHooks.onExpiredExternalTurnDetected) {
      await externalHooks.onExpiredExternalTurnDetected(execCheck.deckId).catch(() => {});
    }
    throw new DocumentError(
      401,
      'UNAUTHORIZED',
      execCheck.reason === 'SESSION_EXPIRED' ? '登录会话已退出或过期，访问凭证已失效' : '外部任务租约或连接凭证已失效',
    );
  }
  const restructureScope = parseStoredRestructureScope(a.restructure_scope);
  return {
    user: { id: a.user_id, username: a.username, name: a.user_name, defaultWorkspaceId: a.default_workspace_id },
    actor: { id: a.id, name: a.name, role: 'agent' },
    agent: {
      id: a.id,
      deckId: a.deck_id,
      slideIds: restructureScope ? [restructureScope.slideId] : a.slide_ids,
      objectIds: restructureScope ? restructureScope.objectIds : a.object_ids,
      restructureScope,
      taskId: a.task_id,
    },
  };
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
  if (lock) {
    const lockedWs = await db.query(
      'SELECT w.id FROM decks d JOIN workspaces w ON w.id=d.workspace_id WHERE d.id=$1 FOR SHARE OF w',
      [deckId],
    );
    if (!lockedWs.rowCount) throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到这份文稿');
  }
  const { rows } = await db.query(
    'SELECT d.workspace_id,d.owner_id,w.owner_id AS workspace_owner,w.name,m.role AS workspace_role,g.role AS grant_role FROM decks d JOIN workspaces w ON w.id=d.workspace_id LEFT JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=$2 LEFT JOIN deck_grants g ON g.deck_id=d.id AND g.user_id=$2 WHERE d.id=$1',
    [deckId, access.user.id],
  );
  if (!rows[0]) throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到这份文稿'); const r = rows[0];
  if (access.agent) {
    if (access.agent.legacy ? r.workspace_id !== defaultWorkspaceId : access.agent.deckId !== deckId) throw new DocumentError(403, 'AGENT_SCOPE', 'Agent 凭证未授权这份文稿');
    if (!access.agent.legacy) {
      const credential = (
        await db.query<{
          id: string;
          deck_id: string | null;
          created_by: string;
          task_id: string | null;
          session_hash: string | null;
          execution_active: boolean;
        }>(
          'SELECT id, deck_id, created_by, task_id, session_hash, execution_active FROM agent_credentials WHERE id=$1 AND NOT revoked',
          [access.agent.id],
        )
      ).rows[0];
      if (!credential) throw new DocumentError(403, 'AGENT_REVOKED', 'Agent 授权已撤销');
      if (!access.agent.reviewOnly) {
        if (!credential.execution_active) {
          throw new DocumentError(403, 'AGENT_INACTIVE', '任务已结束，执行凭证不能继续调用');
        }
        const execCheck = await verifyAgentExecutionContext(db, credential);
        if (!execCheck.ok) {
          throw new DocumentError(
            403,
            execCheck.reason === 'SESSION_EXPIRED' ? 'SESSION_EXPIRED' : 'AGENT_INACTIVE',
            execCheck.reason === 'SESSION_EXPIRED'
              ? '绑定该连接的网页登录会话已退出或过期，禁止继续操作'
              : '外部任务租约或连接凭证已失效，禁止继续操作',
          );
        }
      }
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
const RESTRUCTURE_BOUNDS_EPS = 1.5;

export function elementAabb(element: Pick<ElementInput, 'geometry'>): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  const g = element.geometry;
  const cx = g.x + g.width / 2;
  const cy = g.y + g.height / 2;
  const rad = ((g.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const halfW = (g.width / 2) * cos + (g.height / 2) * sin;
  const halfH = (g.width / 2) * sin + (g.height / 2) * cos;
  return {
    minX: cx - halfW,
    minY: cy - halfH,
    maxX: cx + halfW,
    maxY: cy + halfH,
  };
}

export function buildRestructureScope(deck: Deck, slideId: string, rawObjectIds: readonly string[]): RestructureScope {
  const rawSlide = deck.slides.find(s => s.id === slideId);
  if (!rawSlide) {
    throw new DocumentError(410, 'TASK_PAGE_REMOVED', '任务指定的页面已不存在，请重新选择范围');
  }
  const objectIds = [...new Set(rawObjectIds)].sort();
  if (!objectIds.length) {
    throw new DocumentError(422, 'EMPTY_SELECTION', '请先在画布中选择至少一个对象');
  }
  const selectedSet = new Set(objectIds);
  for (const id of objectIds) {
    const found = rawSlide.elements.find(e => e.id === id);
    if (!found) {
      throw new DocumentError(410, 'TASK_OBJECT_REMOVED', '任务指定的对象已不存在，请重新选择范围');
    }
    if (found.locked) {
      throw new DocumentError(
        422,
        'SELECTION_LOCKED',
        `所选对象“${found.name}”已锁定，请先解锁或取消选中锁定项后再开启选区内重构`,
      );
    }
  }
  const groupVersions: Record<string, number> = {};
  for (const g of rawSlide.groups ?? []) {
    const hasSelected = g.objectIds.some(id => selectedSet.has(id));
    if (!hasSelected) continue;
    const hasExternal = g.objectIds.some(id => !selectedSet.has(id));
    if (hasExternal) {
      throw new DocumentError(
        422,
        'SELECTION_PARTIAL_GROUP',
        `所选对象仅包含组合“${g.name}”的部分成员，请选中完整组合或先取消组合后再开启选区内重构`,
      );
    }
    groupVersions[g.id] = g.version;
  }

  const resolved = resolvedSlide(rawSlide);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const elementVersions: Record<string, number> = {};
  for (const el of resolved.elements) {
    if (!selectedSet.has(el.id)) continue;
    elementVersions[el.id] = el.version;
    const box = elementAabb(el);
    minX = Math.min(minX, box.minX);
    minY = Math.min(minY, box.minY);
    maxX = Math.max(maxX, box.maxX);
    maxY = Math.max(maxY, box.maxY);
  }
  const clampedMinX = Math.max(0, Math.round(minX * 10) / 10);
  const clampedMinY = Math.max(0, Math.round(minY * 10) / 10);
  const clampedMaxX = Math.min(deck.pageSize.width, Math.round(maxX * 10) / 10);
  const clampedMaxY = Math.min(deck.pageSize.height, Math.round(maxY * 10) / 10);
  const externalObjectIds = rawSlide.elements.filter(e => !selectedSet.has(e.id)).map(e => e.id);

  return {
    slideId,
    objectIds,
    externalObjectIds,
    bounds: {
      x: clampedMinX,
      y: clampedMinY,
      width: Math.max(4, Math.round((clampedMaxX - clampedMinX) * 10) / 10),
      height: Math.max(4, Math.round((clampedMaxY - clampedMinY) * 10) / 10),
    },
    deckRevision: deck.revision,
    slideVersion: rawSlide.version,
    elementVersions,
    groupVersions,
  };
}

const IN_PLACE_OBJECT_OP_TYPES = new Set<Operation['type']>([
  'setText',
  'setRichText',
  'setGeometry',
  'setStyle',
  'setImage',
  'setConnector',
  'setTableCell',
  'setTableCells',
  'setTableOptions',
  'setTableGrid',
  'insertTableRow',
  'deleteTableRow',
  'insertTableColumn',
  'deleteTableColumn',
  'setChartData',
  'setChartSeries',
  'setChartOptions',
]);

const GEOM_COMPARE_EPS = 1e-3;

function geometriesEqual(a: Geometry, b: Geometry): boolean {
  return (
    Math.abs(a.x - b.x) <= GEOM_COMPARE_EPS &&
    Math.abs(a.y - b.y) <= GEOM_COMPARE_EPS &&
    Math.abs(a.width - b.width) <= GEOM_COMPARE_EPS &&
    Math.abs(a.height - b.height) <= GEOM_COMPARE_EPS &&
    Math.abs((a.rotation ?? 0) - (b.rotation ?? 0)) <= GEOM_COMPARE_EPS
  );
}

function endpointsEqual(
  a: Connector['start'],
  b: Connector['start'],
): boolean {
  if ('objectId' in a || 'objectId' in b) {
    return 'objectId' in a && 'objectId' in b && a.objectId === b.objectId && a.anchor === b.anchor;
  }
  return Math.abs(a.x - b.x) <= GEOM_COMPARE_EPS && Math.abs(a.y - b.y) <= GEOM_COMPARE_EPS;
}

function connectorsEqual(a: Connector | undefined, b: Connector | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    endpointsEqual(a.start, b.start) &&
    endpointsEqual(a.end, b.end) &&
    Boolean(a.startArrow) === Boolean(b.startArrow) &&
    Boolean(a.endArrow) === Boolean(b.endArrow) &&
    (a.startArrowStyle ?? 'triangle') === (b.startArrowStyle ?? 'triangle') &&
    (a.endArrowStyle ?? 'triangle') === (b.endArrowStyle ?? 'triangle')
  );
}

export function assertSelectionRestructure(
  formalDeck: Deck,
  scope: RestructureScope,
  ops: readonly Operation[],
  reviewOnly = false,
) {
  const denyStatus = reviewOnly ? 409 : 403;
  const formalSlide = formalDeck.slides.find(s => s.id === scope.slideId);
  if (!formalSlide) {
    throw new DocumentError(409, 'SELECTION_STALE', '选区所在页面已被删除，选区重构授权已过期');
  }
  const initialSelected = new Set(scope.objectIds);
  for (const id of scope.objectIds) {
    const el = formalSlide.elements.find(e => e.id === id);
    if (!el) {
      throw new DocumentError(409, 'SELECTION_STALE', '所选对象已被外部删除，原选区授权已过期，请刷新后重新选择');
    }
    if (el.locked) {
      throw new DocumentError(409, 'SELECTION_STALE', '所选对象已被锁定，原选区授权已过期');
    }
    if (scope.elementVersions[id] !== undefined && el.version !== scope.elementVersions[id]) {
      throw new DocumentError(409, 'SELECTION_STALE', '所选对象已被外部修改，原选区授权已过期，请重新选择');
    }
  }

  // Verify no external edit altered groups containing selected objects
  const currentSelectedGroups = (formalSlide.groups ?? []).filter(g => g.objectIds.some(id => initialSelected.has(id)));
  const recordedGroupIds = Object.keys(scope.groupVersions);
  if (
    currentSelectedGroups.length !== recordedGroupIds.length ||
    currentSelectedGroups.some(
      g =>
        scope.groupVersions[g.id] !== g.version ||
        g.objectIds.some(id => !initialSelected.has(id)),
    )
  ) {
    throw new DocumentError(409, 'SELECTION_STALE', '所选对象的组合结构已被外部修改，原选区授权已过期');
  }

  if (!ops.length) return;

  const beforeResolved = resolvedSlide(formalSlide);
  const beforeResolvedById = new Map<string, Element>(beforeResolved.elements.map(e => [e.id, e]));
  const externalFormalElements = formalSlide.elements.filter(e => !initialSelected.has(e.id));
  const externalIds = new Set(externalFormalElements.map(e => e.id));

  const bMinX = scope.bounds.x - RESTRUCTURE_BOUNDS_EPS;
  const bMinY = scope.bounds.y - RESTRUCTURE_BOUNDS_EPS;
  const bMaxX = scope.bounds.x + scope.bounds.width + RESTRUCTURE_BOUNDS_EPS;
  const bMaxY = scope.bounds.y + scope.bounds.height + RESTRUCTURE_BOUNDS_EPS;

  // Identify ALL cross-region connectors (both unselected lines attached to selected objects,
  // and selected lines attached to unselected external objects or out-of-bounds fixed points).
  const externallyDependedTargets = new Set<string>();
  const crossRegionConnectors = new Map<string, { raw: Element; resolvedGeom: Geometry }>();

  for (const el of formalSlide.elements) {
    if (el.type !== 'line' || !el.connector) continue;
    const isSelectedLine = initialSelected.has(el.id);
    if (!isSelectedLine) {
      let touchesSelected = false;
      for (const ep of [el.connector.start, el.connector.end]) {
        if ('objectId' in ep && initialSelected.has(ep.objectId)) {
          externallyDependedTargets.add(ep.objectId);
          touchesSelected = true;
        }
      }
      if (touchesSelected) {
        crossRegionConnectors.set(el.id, {
          raw: el,
          resolvedGeom: beforeResolvedById.get(el.id)!.geometry,
        });
      }
    } else {
      const crossesBoundary = [el.connector.start, el.connector.end].some(ep =>
        'objectId' in ep
          ? !initialSelected.has(ep.objectId)
          : ep.x < bMinX || ep.x > bMaxX || ep.y < bMinY || ep.y > bMaxY,
      );
      if (crossesBoundary) {
        crossRegionConnectors.set(el.id, {
          raw: el,
          resolvedGeom: beforeResolvedById.get(el.id)!.geometry,
        });
      }
    }
  }

  const managedIds = new Set<string>(scope.objectIds);
  const addedIds = new Set<string>();
  const managedGroupIds = new Set<string>(recordedGroupIds);
  const externalGroupIds = new Set(
    (formalSlide.groups ?? []).filter(g => !managedGroupIds.has(g.id)).map(g => g.id),
  );

  for (const op of ops) {
    if (!('slideId' in op) || op.slideId !== scope.slideId || op.type === 'addSlide' || op.type === 'deleteSlide') {
      throw new DocumentError(
        denyStatus,
        'AGENT_OBJECT_SCOPE',
        '选区内重构任务仅允许在授权单页的选区范围内操作，禁止跨页或修改整稿全局设置',
      );
    }

    if (
      op.type === 'renameSlide' ||
      op.type === 'setBackground' ||
      op.type === 'applyLayout' ||
      op.type === 'setLayout' ||
      op.type === 'setNotes' ||
      op.type === 'setObjectState'
    ) {
      throw new DocumentError(
        denyStatus,
        'AGENT_OBJECT_SCOPE',
        '选区内重构禁止修改页面背景、版式、演讲备注或对象锁定/隐藏状态',
      );
    }

    if (op.type === 'addElement') {
      if (op.element.locked) {
        throw new DocumentError(denyStatus, 'AGENT_RESTRUCTURE_LOCKED', '选区内重构新增对象不能设为锁定状态');
      }
      if (externalIds.has(op.element.id)) {
        throw new DocumentError(denyStatus, 'AGENT_OBJECT_SCOPE', '新增对象 ID 与选区外已有对象冲突');
      }
      if (op.element.type === 'line' && op.element.connector) {
        for (const ep of [op.element.connector.start, op.element.connector.end]) {
          if ('objectId' in ep && !managedIds.has(ep.objectId)) {
            throw new DocumentError(
              denyStatus,
              'AGENT_RESTRUCTURE_CROSS_CONNECTOR',
              '选区内重构新增连接线不能锚定到选区外的对象',
            );
          }
        }
      }
      managedIds.add(op.element.id);
      addedIds.add(op.element.id);
      continue;
    }

    if (op.type === 'deleteElement') {
      if (!managedIds.has(op.objectId)) {
        throw new DocumentError(denyStatus, 'AGENT_OBJECT_SCOPE', '禁止删除选区外的对象');
      }
      if (externallyDependedTargets.has(op.objectId)) {
        throw new DocumentError(
          denyStatus,
          'AGENT_RESTRUCTURE_EXTERNAL_DEPENDENCY',
          '该对象被选区外的连接箭头依赖，禁止删除外部依赖目标',
        );
      }
      if (crossRegionConnectors.has(op.objectId)) {
        throw new DocumentError(
          denyStatus,
          'AGENT_RESTRUCTURE_CROSS_CONNECTOR',
          '禁止删除跨选区连接箭头',
        );
      }
      managedIds.delete(op.objectId);
      addedIds.delete(op.objectId);
      continue;
    }

    if (op.type === 'groupElements') {
      if (externalGroupIds.has(op.groupId)) {
        throw new DocumentError(denyStatus, 'AGENT_RESTRUCTURE_EXTERNAL_GROUP', '禁止覆盖选区外已有编组');
      }
      if (op.objectIds.some(id => !managedIds.has(id))) {
        throw new DocumentError(denyStatus, 'AGENT_RESTRUCTURE_EXTERNAL_GROUP', '禁止将选区外对象纳入组合');
      }
      managedGroupIds.add(op.groupId);
      continue;
    }

    if (op.type === 'ungroupElements') {
      if (!managedGroupIds.has(op.groupId)) {
        throw new DocumentError(denyStatus, 'AGENT_RESTRUCTURE_EXTERNAL_GROUP', '禁止解散包含选区外对象的组合');
      }
      managedGroupIds.delete(op.groupId);
      continue;
    }

    if (op.type === 'reorderElements') {
      const extBefore = formalSlide.elements.filter(e => externalIds.has(e.id)).map(e => e.id);
      const extAfter = op.objectIds.filter(id => externalIds.has(id));
      if (
        extBefore.length !== extAfter.length ||
        extBefore.some((id, idx) => extAfter[idx] !== id) ||
        op.objectIds.some(id => !externalIds.has(id) && !managedIds.has(id))
      ) {
        throw new DocumentError(denyStatus, 'AGENT_OBJECT_SCOPE', '调整层级顺序时不得改变选区外对象的相对顺序');
      }
      continue;
    }

    if (IN_PLACE_OBJECT_OP_TYPES.has(op.type) && 'objectId' in op) {
      if (!managedIds.has(op.objectId)) {
        throw new DocumentError(denyStatus, 'AGENT_OBJECT_SCOPE', '禁止修改选区外的对象');
      }
      if (crossRegionConnectors.has(op.objectId)) {
        throw new DocumentError(
          denyStatus,
          'AGENT_RESTRUCTURE_CROSS_CONNECTOR',
          '禁止修改跨选区连接箭头的样式、端点或几何属性',
        );
      }
      if (op.type === 'setConnector') {
        for (const ep of [op.connector.start, op.connector.end]) {
          if ('objectId' in ep && !managedIds.has(ep.objectId)) {
            throw new DocumentError(
              denyStatus,
              'AGENT_RESTRUCTURE_CROSS_CONNECTOR',
              '连接线端点不能连接到选区外的对象',
            );
          }
        }
      }
      continue;
    }

    throw new DocumentError(denyStatus, 'AGENT_OBJECT_SCOPE', '选区内重构包含未授权的操作类型');
  }

  // Simulate replay on formalDeck to verify cross-region connectors, external elements/groups, and all changed resolved geometries
  const simulated = applyBatch(
    formalDeck,
    {
      idempotencyKey: 'restructure_guard',
      readSet: dependenciesFor(formalDeck, [...ops]),
      ops: [...ops],
    },
    { actorRole: 'agent' },
  ).deck;
  const afterRawSlide = simulated.slides.find(s => s.id === scope.slideId)!;
  const afterResolved = resolvedSlide(afterRawSlide);
  const afterResolvedById = new Map<string, Element>(afterResolved.elements.map(e => [e.id, e]));

  // 1. Every cross-region connector (selected or unselected) must keep identical version, endpoints, and resolved geometry
  for (const [connId, beforeConn] of crossRegionConnectors) {
    const afterRaw = afterRawSlide.elements.find(e => e.id === connId);
    const afterRes = afterResolvedById.get(connId);
    if (
      !afterRaw ||
      !afterRes ||
      afterRaw.version !== beforeConn.raw.version ||
      !connectorsEqual(afterRaw.connector, beforeConn.raw.connector) ||
      !geometriesEqual(afterRes.geometry, beforeConn.resolvedGeom)
    ) {
      throw new DocumentError(
        denyStatus,
        'AGENT_RESTRUCTURE_CROSS_CONNECTOR',
        '选区内重构不得影响跨选区连接箭头的版本、端点、样式或几何位置',
      );
    }
  }

  // 2. Every external object must survive with identical version and identical resolved geometry (no external data leaked in message)
  for (const ext of externalFormalElements) {
    const afterExt = afterRawSlide.elements.find(e => e.id === ext.id);
    const beforeExtRes = beforeResolvedById.get(ext.id)!;
    const afterExtRes = afterResolvedById.get(ext.id);
    if (!afterExt || !afterExtRes || afterExt.version !== ext.version || !geometriesEqual(afterExtRes.geometry, beforeExtRes.geometry)) {
      throw new DocumentError(
        denyStatus,
        'AGENT_OBJECT_SCOPE',
        '选区内重构不得影响选区外对象或其连接关系',
      );
    }
  }

  // 3. Every external group must survive with identical version & membership
  for (const extGroup of (formalSlide.groups ?? []).filter(g => externalGroupIds.has(g.id))) {
    const afterGroup = (afterRawSlide.groups ?? []).find(g => g.id === extGroup.id);
    if (
      !afterGroup ||
      afterGroup.version !== extGroup.version ||
      afterGroup.objectIds.length !== extGroup.objectIds.length ||
      afterGroup.objectIds.some((id, i) => extGroup.objectIds[i] !== id)
    ) {
      throw new DocumentError(denyStatus, 'AGENT_RESTRUCTURE_EXTERNAL_GROUP', '选区内重构不得影响选区外组合');
    }
  }

  // 4. Compare before/after resolvedGeometry across ALL managed objects (including auto-growing tables via setTableCell(s)):
  //    any newly added object OR any existing selected object whose resolvedGeometry changed MUST lie within creation-time bounds;
  //    pre-existing overhanging objects whose resolvedGeometry did NOT change may still receive non-geometric text/style edits.
  for (const el of afterResolved.elements) {
    if (externalIds.has(el.id)) continue;
    const beforeEl = beforeResolvedById.get(el.id);
    const geometryChanged = addedIds.has(el.id) || !beforeEl || !geometriesEqual(el.geometry, beforeEl.geometry);
    if (!geometryChanged) continue;
    const box = elementAabb(el);
    if (box.minX < bMinX || box.minY < bMinY || box.maxX > bMaxX || box.maxY > bMaxY) {
      throw new DocumentError(
        denyStatus,
        'AGENT_RESTRUCTURE_OUT_OF_BOUNDS',
        `对象“${el.name}”越出了原选区允许的重构边界 (${Math.round(scope.bounds.x)},${Math.round(scope.bounds.y)},${Math.round(scope.bounds.width)}×${Math.round(scope.bounds.height)})`,
        {
          objectId: el.id,
          allowedBounds: scope.bounds,
          actualBounds: {
            x: Math.round(box.minX * 10) / 10,
            y: Math.round(box.minY * 10) / 10,
            width: Math.round((box.maxX - box.minX) * 10) / 10,
            height: Math.round((box.maxY - box.minY) * 10) / 10,
          },
        },
      );
    }
  }
}

/**
 * Shared object-scope authorization guard for both document ops and draft-scoped `semantic_update`.
 * Ensures ordinary `objects` tasks only touch `access.agent.objectIds`, while `restructureScope` tasks
 * only touch initial selected objects or newly added in-bounds draft objects (never external objects).
 */
export function assertAgentObjectIds(
  access: Access,
  slideId: string,
  targetObjectIds: readonly string[],
  options?: { draft?: Deck },
) {
  assertSlide(access, slideId);
  if (!access.agent) return;
  const rs = access.agent.restructureScope;
  if (rs) {
    if (slideId !== rs.slideId) {
      throw new DocumentError(403, 'AGENT_SCOPE', '此页面不在选区重构授权范围内');
    }
    const externalSet = new Set(rs.externalObjectIds);
    const initialSet = new Set(rs.objectIds);
    const draftSlide = options?.draft?.slides.find(s => s.id === slideId);
    const resolvedDraftSlide = draftSlide ? resolvedSlide(draftSlide) : undefined;
    const bMinX = rs.bounds.x - RESTRUCTURE_BOUNDS_EPS;
    const bMinY = rs.bounds.y - RESTRUCTURE_BOUNDS_EPS;
    const bMaxX = rs.bounds.x + rs.bounds.width + RESTRUCTURE_BOUNDS_EPS;
    const bMaxY = rs.bounds.y + rs.bounds.height + RESTRUCTURE_BOUNDS_EPS;

    for (const id of targetObjectIds) {
      if (externalSet.has(id)) {
        throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '禁止对选区外对象写入语义或修改');
      }
      if (initialSet.has(id)) continue;
      const draftEl = resolvedDraftSlide?.elements.find(e => e.id === id);
      if (!draftEl) {
        throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '目标对象不在当前选区重构草稿授权范围内');
      }
      const box = elementAabb(draftEl);
      if (box.minX < bMinX || box.minY < bMinY || box.maxX > bMaxX || box.maxY > bMaxY) {
        throw new DocumentError(403, 'AGENT_RESTRUCTURE_OUT_OF_BOUNDS', '目标对象超出选区重构授权边界');
      }
    }
    return;
  }

  if (access.agent.objectIds) {
    const allowed = new Set(access.agent.objectIds);
    for (const id of targetObjectIds) {
      if (!allowed.has(id)) {
        throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '本任务只允许操作所选范围内的对象');
      }
    }
  }
}

export async function assertAgentOps(db: DB, deckId: string, access: Access, ops: Operation[], source?: Deck) {
  await assertDeck(db, deckId, access, 'edit', true);
  if (access.agent?.restructureScope) {
    const formalDeck: Deck = source ?? (await db.query('SELECT state FROM decks WHERE id=$1', [deckId])).rows[0].state;
    assertSelectionRestructure(formalDeck, access.agent.restructureScope, ops, Boolean(access.agent.reviewOnly));
  } else if(access.agent?.objectIds){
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
  if (actor.id === 'codex') { const user = await userById('local-editor', db); return { user, actor, agent: { id: 'codex', legacy: true, slideIds: null } }; }
  const { rows } = await db.query('SELECT a.*,u.username,u.name AS user_name,u.default_workspace_id FROM agent_credentials a JOIN users u ON u.id=a.created_by WHERE a.id=$1 AND NOT a.revoked', [actor.id]);
  if (!rows[0]) throw new DocumentError(403, 'AGENT_REVOKED', '原 Agent 授权已撤销');
  const a = rows[0];
  if (a.task_id) {
    const lender = (await db.query<{ created_by: string; active: boolean }>(
      `SELECT w.created_by, NOT w.revoked AND w.execution_active AND EXISTS (
         SELECT 1 FROM user_sessions s WHERE s.user_id=w.created_by AND s.token_hash=w.session_hash AND s.expires_at>now()
       ) AS active
       FROM agent_task_leases l JOIN agent_credentials w ON w.id=l.worker_id
       WHERE l.task_agent_id=$1 AND l.deck_id=$2 AND w.created_by<>$3 LIMIT 1`,
      [actor.id, a.deck_id, a.created_by],
    )).rows[0];
    if (lender) {
      if (!lender.active) throw new DocumentError(403, 'AGENT_REVOKED', '共享 Agent 连接已撤销');
      const user = await userById(lender.created_by, db);
      await assertDeck(db, a.deck_id, { user, actor: { id:user.id, name:user.name, role:'editor' } }, 'edit');
    }
  }
  const restructureScope = parseStoredRestructureScope(a.restructure_scope);
  return {
    user: { id: a.created_by, username: a.username, name: a.user_name, defaultWorkspaceId: a.default_workspace_id },
    actor,
    agent: {
      id: a.id,
      deckId: a.deck_id,
      slideIds: restructureScope ? [restructureScope.slideId] : a.slide_ids,
      objectIds: restructureScope ? restructureScope.objectIds : a.object_ids,
      restructureScope,
      taskId: a.task_id,
      reviewOnly: true,
    },
  };
}
export async function assertAsset(db: DB, assetId: string, access: Access) {
  if (access.admin) return;
  const { rows } = await db.query(`SELECT workspace_id,created_by,deck_id FROM assets WHERE id=$1`, [assetId]); if (!rows[0]) throw new DocumentError(404, 'ASSET_NOT_FOUND', '图片不存在');
  if (access.agent?.legacy && rows[0].workspace_id === defaultWorkspaceId) { await assertWorkspace(db, defaultWorkspaceId, access, 'read'); return; }
  if (access.agent?.deckId === rows[0].deck_id && !access.agent?.slideIds) { await assertDeck(db, rows[0].deck_id, access, 'read'); return; }
  if (access.agent && rows[0].created_by === access.actor.id && rows[0].deck_id) { await assertDeck(db, rows[0].deck_id, access, 'read'); return; }
  if (!access.agent && await workspaceRole(db, rows[0].workspace_id, access)) return;
  // A restored or copied deck can still refer to an image from another workspace.
  // Locate a reference on a readable page without returning the entire historical snapshot.
  const { rows: referenced } = await db.query<{ deck_id: string }>(`
    SELECT d.id AS deck_id FROM decks d
    JOIN workspaces w ON w.id=d.workspace_id
    LEFT JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=$2
    WHERE (w.owner_id=$2 OR m.user_id IS NOT NULL)
      AND ($3::text IS NULL OR d.id=$3) AND ($4::text IS NULL OR w.id=$4)
      AND EXISTS (
        SELECT 1 FROM deck_versions v WHERE v.deck_id=d.id AND (
          v.state->'logo'->>'assetId'=$1 OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(v.state->'slides') s
            WHERE ($5::text[] IS NULL OR s->>'id'=ANY($5)) AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(s->'elements') e WHERE e->>'assetId'=$1
            )
          )
        )
      )
    LIMIT $6`, [assetId, access.user.id, access.agent?.deckId ?? null,
    access.agent?.legacy ? defaultWorkspaceId : null, access.agent?.slideIds ?? null, access.agent?.legacy ? null : 1]);
  for (const { deck_id } of referenced) {
    try { await assertDeck(db, deck_id, access, 'read'); return; }
    catch (e) { if (!(e instanceof DocumentError) || ![403,404].includes(e.status)) throw e; }
  }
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
export async function logout(access: Access) {
  if (!access.sessionHash) return;
  const sessionHash = access.sessionHash;
  await transaction(async db => {
    await db.query('DELETE FROM user_sessions WHERE token_hash=$1', [sessionHash]);
    const affectedDecks = (
      await db.query<{ deck_id: string }>(
        `SELECT DISTINCT deck_id FROM (
           SELECT deck_id FROM agent_connect_tickets WHERE created_by=$1 AND session_hash=$2 AND status IN ('waiting','pending')
           UNION
           SELECT deck_id FROM agent_connect_sessions WHERE created_by=$1 AND initiator_session_hash=$2 AND status IN ('PENDING','READY')
           UNION
           SELECT deck_id FROM agent_credentials WHERE created_by=$1 AND credential_kind='worker' AND (NOT revoked OR execution_active)
         ) d
         WHERE deck_id IS NOT NULL
         ORDER BY deck_id ASC`,
        [access.user.id, sessionHash],
      )
    ).rows;
    if (affectedDecks.length) {
      await db.query(
        'SELECT id FROM decks WHERE id = ANY($1::text[]) ORDER BY id ASC FOR UPDATE',
        [affectedDecks.map(r => r.deck_id)],
      );
    }
    await db.query(
      `UPDATE agent_connect_tickets
       SET status='cancelled'
       WHERE created_by=$1 AND session_hash=$2 AND status IN ('waiting','pending')`,
      [access.user.id, sessionHash],
    );
    await db.query(
      `UPDATE agent_connect_sessions
       SET status=CASE WHEN status='PENDING' THEN 'REJECTED' ELSE status END, token=NULL
       WHERE created_by=$1 AND initiator_session_hash=$2 AND status IN ('PENDING','READY')`,
      [access.user.id, sessionHash],
    );
    if (externalHooks.onSessionLogout) {
      await externalHooks.onSessionLogout(db, access.user.id, sessionHash);
    }
  });
}
export async function accessActive(access: Access) { if (access.sessionHash && !(await pool.query('SELECT token_hash FROM user_sessions WHERE token_hash=$1 AND expires_at>now()', [access.sessionHash])).rowCount) return false; return true; }
export async function profile(access: Access) {
  const { rows } = await pool.query('SELECT w.id,w.name,m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=$1 ORDER BY w.created_at,w.id', [access.user.id]);
  return { user: access.user, capabilities: { binaryPptxImport: true }, workspaces: rows as { id: string; name: string; role: MemberRole }[] };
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
    const wsDecks = (await db.query<{ id: string }>('SELECT id FROM decks WHERE workspace_id=$1 ORDER BY id FOR UPDATE', [workspaceId])).rows;
    await db.query('SELECT id FROM workspaces WHERE id=$1 FOR UPDATE', [workspaceId]); await assertWorkspace(db, workspaceId, access, 'manage');
    const { rows } = await db.query('SELECT owner_id FROM workspaces WHERE id=$1', [workspaceId]); if (rows[0].owner_id === userId) throw new DocumentError(422, 'WORKSPACE_OWNER', '不能移除或降级工作空间所有者');
    if (role) { if (!(await db.query('UPDATE workspace_members SET role=$3 WHERE workspace_id=$1 AND user_id=$2 RETURNING user_id', [workspaceId, userId, role])).rowCount) throw new DocumentError(404, 'MEMBER_NOT_FOUND', '成员不存在'); }
    else { await db.query('DELETE FROM deck_grants WHERE user_id=$1 AND deck_id IN(SELECT id FROM decks WHERE workspace_id=$2)', [userId, workspaceId]); await db.query('DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [workspaceId, userId]); }
    if (externalHooks.onUserDeckRoleChanged) {
      for (const d of wsDecks) {
        await externalHooks.onUserDeckRoleChanged(db, d.id, userId);
      }
    }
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
  return transaction(async db => {
    // Align row-lock order strictly with formal commit / decideProposalInTransaction: decks FOR UPDATE -> workspaces FOR SHARE
    const lockedDeck = await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE', [deckId]);
    if (!lockedDeck.rowCount) throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到这份文稿');
    const p = await assertDeck(db, deckId, access, 'manage', true);
    const { rows } = await db.query('SELECT d.owner_id,w.owner_id AS workspace_owner FROM decks d JOIN workspaces w ON w.id=d.workspace_id WHERE d.id=$1', [deckId]);
    if ([rows[0].owner_id, rows[0].workspace_owner].includes(userId)) throw new DocumentError(422, 'DOCUMENT_OWNER', '不能降级文稿或工作空间所有者');
    if (!(await db.query('SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [p.workspaceId, userId])).rowCount) throw new DocumentError(422, 'NOT_WORKSPACE_MEMBER', '请先邀请该账号加入工作空间');
    if (role) await db.query('INSERT INTO deck_grants(deck_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT(deck_id,user_id) DO UPDATE SET role=excluded.role', [deckId, userId, role]); else await db.query('DELETE FROM deck_grants WHERE deck_id=$1 AND user_id=$2', [deckId, userId]);
    if (externalHooks.onUserDeckRoleChanged) {
      await externalHooks.onUserDeckRoleChanged(db, deckId, userId);
    }
    await db.query("INSERT INTO events(deck_id,kind,actor,data) VALUES($1,'access.changed',$2,$3)", [deckId, access.actor, { userId }]);
    return { ok: true };
  });
}
export async function listAgents(deckId: string, access: Access) { await assertDeck(pool, deckId, access, 'edit'); const { rows } = await pool.query('SELECT id,name,created_by AS "createdBy",slide_ids AS "slideIds",revoked,execution_active AS "executionActive",created_at AS "createdAt" FROM agent_credentials WHERE deck_id=$1 ORDER BY created_at DESC', [deckId]); return rows; }
export async function createAgent(deckId: string, name: string, slideIds: string[] | null, access: Access) {
  return transaction(async db => {
    const deckRows = await db.query('SELECT state FROM decks WHERE id=$1 FOR UPDATE', [deckId]);
    if (!deckRows.rowCount) throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到这份文稿');
    await assertDeck(db, deckId, access, 'edit', true);
    if (access.agent) throw new DocumentError(403, 'FORBIDDEN', 'Agent 不能再创建凭证');
    if (slideIds) { if (!slideIds.length || slideIds.some(id => !deckRows.rows[0].state.slides.some((s: any) => s.id === id))) throw new DocumentError(422, 'INVALID_AGENT_PAGES', '授权页面必须属于当前文稿'); }
    const id = uid('agent'), token = randomBytes(32).toString('base64url');
    await db.query('INSERT INTO agent_credentials(id,name,token_hash,deck_id,created_by,slide_ids) VALUES($1,$2,$3,$4,$5,$6)', [id, name, hash(token), deckId, access.user.id, slideIds ? JSON.stringify([...new Set(slideIds)]) : null]);
    return { id, name, token, deckId, slideIds };
  });
}
export async function revokeAgent(deckId: string, id: string, access: Access) {
  return transaction(async db => {
    // Align row-lock order strictly with formal commit / decideProposalInTransaction: decks FOR UPDATE -> workspaces FOR SHARE -> agent_credentials FOR UPDATE
    const lockedDeck = await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE', [deckId]);
    if (!lockedDeck.rowCount) throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到这份文稿');
    const p = await assertDeck(db, deckId, access, 'edit', true);
    const { rows } = await db.query('SELECT created_by, session_mode FROM agent_credentials WHERE id=$1 AND deck_id=$2 FOR UPDATE', [id, deckId]);
    if (!rows[0] || ((!p.canManage || rows[0].session_mode === 'direct') && rows[0].created_by !== access.user.id)) throw new DocumentError(403, 'FORBIDDEN', '只能撤销自己创建的 Agent 或由文稿所有者管理');
    await db.query('UPDATE agent_credentials SET revoked=true, execution_active=false WHERE id=$1', [id]);
    await db.query('UPDATE agent_connect_sessions SET token=NULL WHERE credential_id=$1', [id]);
    if (externalHooks.onAgentRevoked) {
      await externalHooks.onAgentRevoked(db, deckId, id);
    }
    return { ok: true };
  });
}

export async function renameAgent(deckId: string, id: string, rawName: string, access: Access): Promise<{ ok: true }> {
  if (access.agent) throw new DocumentError(403, 'FORBIDDEN', 'Agent 不能修改连接名称');
  const cleanedName = rawName.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (!cleanedName || cleanedName.length > 80) {
    throw new DocumentError(422, 'INVALID_AGENT_NAME', 'Agent 名称长度需为 1-80 个字符');
  }
  return transaction(async db => {
    const lockedDeck = await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE', [deckId]);
    if (!lockedDeck.rowCount) throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到这份文稿');
    await assertDeck(db, deckId, access, 'edit', true);
    const { rows } = await db.query<{
      id: string;
      created_by: string;
      revoked: boolean;
      execution_active: boolean;
      task_id: string | null;
    }>(
      'SELECT id, created_by, revoked, execution_active, task_id FROM agent_credentials WHERE id=$1 AND deck_id=$2 FOR UPDATE',
      [id, deckId],
    );
    const row = rows[0];
    if (!row) throw new DocumentError(404, 'AGENT_NOT_FOUND', '找不到指定的 Agent 连接');
    if (row.created_by !== access.user.id) {
      throw new DocumentError(403, 'FORBIDDEN', '仅所属用户可修改该 Agent 名称');
    }
    if (row.task_id !== null) {
      throw new DocumentError(422, 'INVALID_AGENT', '单轮任务临时执行令牌不支持改名');
    }
    if (row.revoked || !row.execution_active) {
      throw new DocumentError(409, 'AGENT_REVOKED', '该 Agent 连接已断开或撤销');
    }
    await db.query('UPDATE agent_credentials SET name=$2 WHERE id=$1', [id, cleanedName]);
    return { ok: true };
  });
}

function connectTicketTtlMs(): number {
  const override = process.env.SUSLIDE_CONNECT_TICKET_TTL_MS;
  if (override !== undefined) {
    const n = Number(override);
    if (Number.isFinite(n) && n >= 200) return n;
  }
  return 5 * 60 * 1000;
}

function assertHumanWebSession(access: Access): string {
  if (access.agent || !access.sessionHash) {
    throw new DocumentError(403, 'WEB_SESSION_REQUIRED', '仅网页登录的人类编辑者会话可发起或管理配对票据');
  }
  return access.sessionHash;
}

export async function createConnectTicket(
  deckId: string,
  access: Access,
): Promise<{ id: string; ticket: string; expiresAt: string }> {
  const sessionHash = assertHumanWebSession(access);
  return transaction(async db => {
    const lockedDeck = await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE', [deckId]);
    if (!lockedDeck.rowCount) throw new DocumentError(404, 'DECK_NOT_FOUND', '文稿不存在');
    const liveSession = await db.query(
      'SELECT 1 FROM user_sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at > now()',
      [sessionHash, access.user.id],
    );
    if (!liveSession.rowCount) {
      throw new DocumentError(401, 'SESSION_EXPIRED', '网页登录会话已过期，请重新登录');
    }
    await assertDeck(db, deckId, access, 'edit', true);

    const id = uid('ticket');
    const ticket = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + connectTicketTtlMs()).toISOString();
    await db.query(
      `INSERT INTO agent_connect_tickets(id, ticket_hash, deck_id, created_by, session_hash, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'waiting', $6)`,
      [id, hash(ticket), deckId, access.user.id, sessionHash, expiresAt],
    );
    return { id, ticket, expiresAt };
  });
}

function formatConnectSessionSummary(row: {
  id: string;
  binding_code: string;
  agent_name: string;
  deck_id: string;
  deck_title: string;
  status: ConnectSessionSummary['status'];
  slide_ids: string[] | null;
  purpose: string | null;
  cli: WorkerCli | null;
  expires_at: Date | string;
}): ConnectSessionSummary {
  const purpose: ConnectPurpose = row.purpose === 'worker' ? 'worker' : 'mcp';
  const cli: WorkerCli | undefined = row.cli ?? (purpose === 'worker' ? 'codex' : undefined);
  const expiresIso = row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at);
  return {
    id: row.id,
    bindingCode: row.binding_code,
    agentName: row.agent_name,
    deckId: row.deck_id,
    deckTitle: row.deck_title,
    status: row.status,
    slideIds: row.slide_ids,
    purpose,
    ...(cli ? { cli } : {}),
    expiresAt: expiresIso,
    mcpUrl: `http://127.0.0.1:${process.env.API_PORT ?? 3001}/mcp`,
  };
}

async function expireConnectArtifactsInOrder(
  deckId: string,
  ticketId: string | null,
  sessionId: string | null,
) {
  await transaction(async db => {
    const lockedDeck = await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE', [deckId]);
    if (!lockedDeck.rowCount) return;
    if (ticketId) {
      await db.query('SELECT id FROM agent_connect_tickets WHERE id=$1 AND deck_id=$2 FOR UPDATE', [ticketId, deckId]);
    }
    if (sessionId) {
      await db.query('SELECT id FROM agent_connect_sessions WHERE id=$1 AND deck_id=$2 FOR UPDATE', [sessionId, deckId]);
    }
    if (ticketId) {
      await db.query(
        "UPDATE agent_connect_tickets SET status='expired' WHERE id=$1 AND status IN ('waiting','pending','ready')",
        [ticketId],
      );
    }
    if (sessionId) {
      await db.query(
        "UPDATE agent_connect_sessions SET status='EXPIRED', token=NULL WHERE id=$1 AND status IN ('PENDING','READY')",
        [sessionId],
      );
    }
  });
}

export async function getConnectTicket(
  deckId: string,
  ticketId: string,
  access: Access,
): Promise<{ status: ConnectTicketStatus; expiresAt: string; session?: ConnectSessionSummary }> {
  const sessionHash = assertHumanWebSession(access);
  await assertDeck(pool, deckId, access, 'edit');

  const { rows } = await pool.query<{
    id: string;
    deck_id: string;
    created_by: string;
    session_hash: string;
    status: ConnectTicketStatus;
    session_id: string | null;
    expires_at: Date;
    s_id: string | null;
    s_binding_code: string | null;
    s_agent_name: string | null;
    s_status: ConnectSessionSummary['status'] | null;
    s_slide_ids: string[] | null;
    s_purpose: string | null;
    s_cli: WorkerCli | null;
    s_expires_at: Date | null;
    s_credential_id: string | null;
    cred_revoked: boolean | null;
    deck_title: string;
  }>(
    `SELECT t.id, t.deck_id, t.created_by, t.session_hash, t.status, t.session_id, t.expires_at,
            s.id AS s_id, s.binding_code AS s_binding_code, s.agent_name AS s_agent_name,
            s.status AS s_status, s.slide_ids AS s_slide_ids, s.purpose AS s_purpose,
            s.cli AS s_cli, s.expires_at AS s_expires_at, s.credential_id AS s_credential_id,
            c.revoked AS cred_revoked,
            d.state->>'title' AS deck_title
     FROM agent_connect_tickets t
     JOIN decks d ON d.id = t.deck_id
     LEFT JOIN agent_connect_sessions s ON s.id = t.session_id
     LEFT JOIN agent_credentials c ON c.id = s.credential_id
     WHERE t.id = $1 AND t.deck_id = $2`,
    [ticketId, deckId],
  );
  const row = rows[0];
  if (!row) throw new DocumentError(404, 'TICKET_NOT_FOUND', '找不到对应的配对票据');
  if (row.created_by !== access.user.id || row.session_hash !== sessionHash) {
    throw new DocumentError(403, 'FORBIDDEN', '仅发起该配对票据的原网页会话可查询状态');
  }

  const nowMs = Date.now();
  const expiresAt = row.expires_at.toISOString();

  if (row.status === 'cancelled' || row.s_status === 'REJECTED') {
    return { status: 'cancelled', expiresAt };
  }

  const ticketExpired = row.expires_at.getTime() <= nowMs;
  if (!row.s_id) {
    if (row.status === 'expired' || ticketExpired) {
      if (row.status === 'waiting') {
        await expireConnectArtifactsInOrder(deckId, row.id, null);
      }
      return { status: 'expired', expiresAt };
    }
    return { status: 'waiting', expiresAt };
  }

  const sessionExpired = row.s_expires_at ? row.s_expires_at.getTime() <= nowMs : ticketExpired;
  if (row.s_status === 'CONNECTED') {
    if (row.cred_revoked) {
      return { status: 'cancelled', expiresAt };
    }
    return {
      status: 'connected',
      expiresAt,
      session: formatConnectSessionSummary({
        id: row.s_id,
        binding_code: row.s_binding_code!,
        agent_name: row.s_agent_name!,
        deck_id: row.deck_id,
        deck_title: row.deck_title,
        status: 'CONNECTED',
        slide_ids: row.s_slide_ids,
        purpose: row.s_purpose,
        cli: row.s_cli,
        expires_at: row.s_expires_at ?? row.expires_at,
      }),
    };
  }

  if (row.s_status === 'EXPIRED' || row.status === 'expired' || ticketExpired || sessionExpired) {
    if (row.status !== 'expired' || row.s_status !== 'EXPIRED') {
      await expireConnectArtifactsInOrder(deckId, row.id, row.s_id);
    }
    return { status: 'expired', expiresAt };
  }

  if (row.s_status === 'READY') {
    if (row.cred_revoked) {
      return { status: 'cancelled', expiresAt };
    }
    return {
      status: 'ready',
      expiresAt,
      session: formatConnectSessionSummary({
        id: row.s_id,
        binding_code: row.s_binding_code!,
        agent_name: row.s_agent_name!,
        deck_id: row.deck_id,
        deck_title: row.deck_title,
        status: 'READY',
        slide_ids: row.s_slide_ids,
        purpose: row.s_purpose,
        cli: row.s_cli,
        expires_at: row.s_expires_at ?? row.expires_at,
      }),
    };
  }

  return {
    status: 'pending',
    expiresAt,
    session: formatConnectSessionSummary({
      id: row.s_id,
      binding_code: row.s_binding_code!,
      agent_name: row.s_agent_name!,
      deck_id: row.deck_id,
      deck_title: row.deck_title,
      status: 'PENDING',
      slide_ids: row.s_slide_ids,
      purpose: row.s_purpose,
      cli: row.s_cli,
      expires_at: row.s_expires_at ?? row.expires_at,
    }),
  };
}

export async function cancelConnectTicket(
  deckId: string,
  ticketId: string,
  access: Access,
): Promise<{ ok: true }> {
  const sessionHash = assertHumanWebSession(access);
  return transaction(async db => {
    const lockedDeck = await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE', [deckId]);
    if (!lockedDeck.rowCount) throw new DocumentError(404, 'DECK_NOT_FOUND', '文稿不存在');
    await assertDeck(db, deckId, access, 'edit', true);

    const tRow = (
      await db.query<{
        id: string;
        created_by: string;
        session_hash: string;
        status: ConnectTicketStatus;
        session_id: string | null;
      }>(
        'SELECT id, created_by, session_hash, status, session_id FROM agent_connect_tickets WHERE id=$1 AND deck_id=$2 FOR UPDATE',
        [ticketId, deckId],
      )
    ).rows[0];
    if (!tRow) throw new DocumentError(404, 'TICKET_NOT_FOUND', '找不到对应的配对票据');
    if (tRow.created_by !== access.user.id || tRow.session_hash !== sessionHash) {
      throw new DocumentError(403, 'FORBIDDEN', '仅发起该配对票据的原网页会话可取消');
    }

    if (tRow.session_id) {
      const sRow = (
        await db.query<{ id: string; status: string }>(
          'SELECT id, status FROM agent_connect_sessions WHERE id=$1 FOR UPDATE',
          [tRow.session_id],
        )
      ).rows[0];
      if (sRow && (sRow.status === 'READY' || sRow.status === 'CONNECTED')) {
        throw new DocumentError(409, 'TICKET_ALREADY_APPROVED', '配对已确认生效，如需断开请撤销该 Agent 连接');
      }
      if (sRow && sRow.status === 'PENDING') {
        await db.query("UPDATE agent_connect_sessions SET status='REJECTED', token=NULL WHERE id=$1", [sRow.id]);
      }
    }

    if (tRow.status !== 'cancelled') {
      await db.query("UPDATE agent_connect_tickets SET status='cancelled' WHERE id=$1", [tRow.id]);
    }
    return { ok: true };
  });
}

export type ConnectSessionSummary = {
  id: string;
  bindingCode: string;
  agentName: string;
  deckId: string;
  deckTitle: string;
  status: 'PENDING' | 'READY' | 'CONNECTED' | 'REJECTED' | 'EXPIRED';
  slideIds: string[] | null;
  purpose: ConnectPurpose;
  cli?: WorkerCli;
  expiresAt: string;
  token?: string;
  mcpUrl: string;
};

function generateBindingCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

export async function initConnectSession(
  deckId: string,
  agentName: string,
  deviceSecret: string,
  slideIds: string[] | null,
  access?: Access,
  options?: { purpose?: ConnectPurpose; cli?: WorkerCli; ticket?: string },
): Promise<ConnectSessionSummary> {
  return transaction(async db => {
    // Strictly lock `decks FOR UPDATE` -> `workspaces FOR SHARE` -> `agent_connect_tickets FOR UPDATE` -> `agent_connect_sessions`
    const { rows: deckRows } = await db.query(
      "SELECT id, workspace_id, state->>'title' AS title, owner_id, state FROM decks WHERE id=$1 FOR UPDATE",
      [deckId],
    );
    if (!deckRows[0]) throw new DocumentError(404, 'DECK_NOT_FOUND', '文稿不存在');
    if (deckRows[0].workspace_id) {
      await db.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE', [deckRows[0].workspace_id]);
    }
    if (access) {
      await assertDeck(db, deckId, access, 'edit', true);
    }
    if (slideIds) {
      if (!slideIds.length || slideIds.some(id => !deckRows[0].state.slides.some((s: any) => s.id === id))) {
        throw new DocumentError(422, 'INVALID_AGENT_PAGES', '授权页面必须属于当前文稿');
      }
    }

    let ticketId: string | null = null;
    let initiatorSessionHash: string | null = null;
    let sessionMode: WorkerSessionMode | null = null;
    let expiresAt: string;
    let createdBy: string;
    let purpose: ConnectPurpose;

    if (options?.ticket !== undefined) {
      const rawTicket = options.ticket.trim();
      if (!rawTicket) {
        throw new DocumentError(404, 'TICKET_INVALID', '配对票据无效');
      }
      if (options.purpose !== undefined && options.purpose !== 'worker') {
        throw new DocumentError(422, 'INVALID_TICKET_PURPOSE', '配对票据仅支持外部任务 Worker 连接');
      }
      const ticketHash = hash(rawTicket);
      const ticketRow = (
        await db.query<{
          id: string;
          deck_id: string;
          created_by: string;
          session_hash: string;
          status: ConnectTicketStatus;
          session_id: string | null;
          expires_at: Date;
        }>(
          'SELECT id, deck_id, created_by, session_hash, status, session_id, expires_at FROM agent_connect_tickets WHERE ticket_hash=$1 AND deck_id=$2 FOR UPDATE',
          [ticketHash, deckId],
        )
      ).rows[0];

      if (!ticketRow) {
        const otherDeckTicket = (
          await db.query<{ deck_id: string }>('SELECT deck_id FROM agent_connect_tickets WHERE ticket_hash=$1', [
            ticketHash,
          ])
        ).rows[0];
        if (otherDeckTicket) {
          throw new DocumentError(403, 'TICKET_DECK_MISMATCH', '配对票据不属于当前文稿');
        }
        throw new DocumentError(404, 'TICKET_INVALID', '配对票据无效或不存在');
      }
      if (ticketRow.status === 'cancelled') {
        throw new DocumentError(410, 'TICKET_CANCELLED', '配对票据已取消，请在网页重新生成连接命令');
      }
      if (ticketRow.status === 'expired' || ticketRow.expires_at.getTime() <= Date.now()) {
        throw new DocumentError(410, 'TICKET_EXPIRED', '配对票据已过期，请在网页重新生成连接命令');
      }
      if (ticketRow.status !== 'waiting' || ticketRow.session_id !== null) {
        throw new DocumentError(409, 'TICKET_ALREADY_USED', '该一次性配对票据已被使用，请在网页重新生成连接命令');
      }

      // Ensure the originating human web session is still active and authorized to edit this deck (using same tx `db`, never `pool`!)
      const activeInitiatorSession = await db.query(
        'SELECT 1 FROM user_sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at > now()',
        [ticketRow.session_hash, ticketRow.created_by],
      );
      if (!activeInitiatorSession.rowCount) {
        throw new DocumentError(401, 'SESSION_EXPIRED', '发起配对的网页登录会话已退出或过期');
      }
      const initiatorUser = await userById(ticketRow.created_by, db);
      await assertDeck(db, deckId, {
        user: initiatorUser,
        sessionHash: ticketRow.session_hash,
        actor: { id: initiatorUser.id, name: initiatorUser.name, role: 'editor' },
      }, 'edit', true);

      ticketId = ticketRow.id;
      initiatorSessionHash = ticketRow.session_hash;
      sessionMode = 'direct';
      expiresAt = ticketRow.expires_at.toISOString();
      createdBy = ticketRow.created_by;
      purpose = 'worker';
    } else {
      purpose = options?.purpose ?? 'mcp';
      expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      createdBy = access?.user?.id ?? deckRows[0].owner_id;
    }

    const cli: WorkerCli | undefined = purpose === 'worker' ? (options?.cli ?? 'codex') : options?.cli;
    const id = uid('conn');
    let bindingCode = generateBindingCode();
    for (let attempts = 0; attempts < 5; attempts++) {
      const exists = (await db.query('SELECT id FROM agent_connect_sessions WHERE binding_code=$1 AND status=\'PENDING\' AND expires_at > now()', [bindingCode])).rowCount;
      if (!exists) break;
      bindingCode = generateBindingCode();
    }
    await db.query(`
      INSERT INTO agent_connect_sessions(
        id, binding_code, agent_name, deck_id, created_by, slide_ids, device_secret_hash,
        status, expires_at, purpose, cli, ticket_id, initiator_session_hash, session_mode
      )
      VALUES($1, $2, $3, $4, $5, $6, $7, 'PENDING', $8, $9, $10, $11, $12, $13)
    `, [
      id,
      bindingCode,
      agentName,
      deckId,
      createdBy,
      slideIds ? JSON.stringify(slideIds) : null,
      hash(deviceSecret),
      expiresAt,
      purpose,
      cli ?? null,
      ticketId,
      initiatorSessionHash,
      sessionMode,
    ]);

    if (ticketId) {
      const claimedTicket = await db.query(
        `UPDATE agent_connect_tickets
         SET status='pending', session_id=$2, claimed_at=now()
         WHERE id=$1 AND status='waiting' AND session_id IS NULL`,
        [ticketId, id],
      );
      if (!claimedTicket.rowCount) {
        throw new DocumentError(409, 'TICKET_ALREADY_USED', '该一次性配对票据已被使用');
      }
    }

    return {
      id,
      bindingCode,
      agentName,
      deckId,
      deckTitle: deckRows[0].title,
      status: 'PENDING',
      slideIds,
      purpose,
      ...(cli ? { cli } : {}),
      expiresAt,
      mcpUrl: `http://127.0.0.1:${process.env.API_PORT ?? 3001}/mcp`
    };
  });
}

export async function inspectConnectSession(code: string, access: Access): Promise<ConnectSessionSummary> {
  const normCode = code.trim().toUpperCase();
  const { rows } = await pool.query(`
    SELECT s.*, d.state->>'title' as deck_title,
           t.status AS ticket_status, t.expires_at AS ticket_expires_at
    FROM agent_connect_sessions s
    JOIN decks d ON d.id = s.deck_id
    LEFT JOIN agent_connect_tickets t ON t.id = s.ticket_id
    WHERE s.binding_code = $1
  `, [normCode]);
  if (!rows[0]) throw new DocumentError(404, 'CONNECT_NOT_FOUND', '未找到对应连接请求或已失效');
  const row = rows[0];
  if (row.ticket_id) {
    if (access.agent || !access.sessionHash || row.created_by !== access.user.id || row.initiator_session_hash !== access.sessionHash) {
      throw new DocumentError(403, 'TICKET_SESSION_MISMATCH', '配对票据连接仅允许发起该票据的原网页会话查看或确认');
    }
    await assertDeck(pool, row.deck_id, access, 'edit');
    if (row.ticket_status === 'cancelled') {
      row.status = 'REJECTED';
    } else if (
      row.status === 'PENDING' &&
      ((row.ticket_expires_at && new Date(row.ticket_expires_at).getTime() <= Date.now()) ||
        new Date(row.expires_at).getTime() <= Date.now())
    ) {
      await expireConnectArtifactsInOrder(row.deck_id, row.ticket_id, row.id);
      row.status = 'EXPIRED';
    }
  } else {
    await assertDeck(pool, row.deck_id, access, 'read');
    if (row.status === 'PENDING' && new Date(row.expires_at).getTime() <= Date.now()) {
      await expireConnectArtifactsInOrder(row.deck_id, null, row.id);
      row.status = 'EXPIRED';
    }
  }
  const purpose: ConnectPurpose = row.purpose === 'worker' ? 'worker' : 'mcp';
  const cli: WorkerCli | undefined = row.cli ?? (purpose === 'worker' ? 'codex' : undefined);
  return {
    id: row.id,
    bindingCode: row.binding_code,
    agentName: row.agent_name,
    deckId: row.deck_id,
    deckTitle: row.deck_title,
    status: row.status,
    slideIds: row.slide_ids,
    purpose,
    ...(cli ? { cli } : {}),
    expiresAt: row.expires_at,
    mcpUrl: `http://127.0.0.1:${process.env.API_PORT ?? 3001}/mcp`
  };
}

export async function approveConnectSession(code: string, slideIds: string[] | null | undefined, access: Access): Promise<ConnectSessionSummary> {
  return transaction(async db => {
    const normCode = code.trim().toUpperCase();
    // Non-locking lookup of immutable `(id, deck_id, ticket_id)` so we strictly lock `decks` -> `workspaces` -> `ticket` -> `session`
    const pre = (
      await db.query<{ id: string; deck_id: string; ticket_id: string | null }>(
        'SELECT id, deck_id, ticket_id FROM agent_connect_sessions WHERE binding_code=$1',
        [normCode],
      )
    ).rows[0];
    if (!pre) throw new DocumentError(404, 'CONNECT_NOT_FOUND', '未找到对应连接请求');

    const deckRow = (
      await db.query<{ id: string; title: string; state: Deck }>(
        "SELECT id, state->>'title' AS title, state FROM decks WHERE id=$1 FOR UPDATE",
        [pre.deck_id],
      )
    ).rows[0];
    if (!deckRow) throw new DocumentError(404, 'DECK_NOT_FOUND', '文稿不存在');

    const tRow = pre.ticket_id
      ? (
          await db.query<{ id: string; status: ConnectTicketStatus; expires_at: Date }>(
            'SELECT id, status, expires_at FROM agent_connect_tickets WHERE id=$1 AND deck_id=$2 FOR UPDATE',
            [pre.ticket_id, deckRow.id],
          )
        ).rows[0]
      : null;

    const s = (
      await db.query(
        'SELECT * FROM agent_connect_sessions WHERE id=$1 AND deck_id=$2 FOR UPDATE',
        [pre.id, deckRow.id],
      )
    ).rows[0];
    if (!s) throw new DocumentError(404, 'CONNECT_NOT_FOUND', '未找到对应连接请求');

    if (s.ticket_id) {
      if (access.agent || !access.sessionHash || s.created_by !== access.user.id || s.initiator_session_hash !== access.sessionHash) {
        throw new DocumentError(403, 'TICKET_SESSION_MISMATCH', '配对票据连接仅允许发起该票据的原网页会话确认');
      }
    }
    await assertDeck(db, deckRow.id, access, 'edit', true);

    if (s.ticket_id) {
      if (!tRow || tRow.status === 'cancelled') {
        throw new DocumentError(400, 'CONNECT_INVALID', '配对票据已取消或已失效');
      }
      if (tRow.status === 'expired' || tRow.expires_at.getTime() <= Date.now()) {
        throw new DocumentError(400, 'CONNECT_INVALID', '配对票据已过期，请重新生成连接命令');
      }
      if (tRow.status !== 'pending') {
        throw new DocumentError(400, 'CONNECT_INVALID', '配对票据状态无效或已被处理');
      }
    }
    if (s.status !== 'PENDING' || new Date(s.expires_at).getTime() <= Date.now()) {
      throw new DocumentError(400, 'CONNECT_INVALID', '绑定请求已失效或已被处理');
    }

    const effectiveSlides = slideIds !== undefined ? slideIds : s.slide_ids;
    if (effectiveSlides) {
      if (!effectiveSlides.length || effectiveSlides.some((id: string) => !deckRow.state.slides.some((sl: any) => sl.id === id))) {
        throw new DocumentError(422, 'INVALID_AGENT_PAGES', '授权页面必须属于当前文稿');
      }
    }

    const purpose: ConnectPurpose = s.purpose === 'worker' ? 'worker' : 'mcp';
    const cli: WorkerCli | undefined = s.cli ?? (purpose === 'worker' ? 'codex' : undefined);
    const sessionMode: WorkerSessionMode | null = s.session_mode === 'direct' ? 'direct' : null;
    const normalizedSlides = effectiveSlides ? [...new Set(effectiveSlides as string[])] : null;
    const boundSessionHash: string | null = s.ticket_id ? s.initiator_session_hash : (access.sessionHash ?? null);

    const agentId = uid('agent'), rawToken = randomBytes(32).toString('base64url');
    await db.query(`
      INSERT INTO agent_credentials(id, name, token_hash, deck_id, created_by, slide_ids, credential_kind, cli, session_hash, session_mode)
      VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    `, [agentId, s.agent_name, hash(rawToken), s.deck_id, access.user.id, normalizedSlides ? JSON.stringify(normalizedSlides) : null, purpose, cli ?? null, boundSessionHash, sessionMode]);

    if (purpose === 'worker' && externalHooks.onWorkerApproved) {
      await externalHooks.onWorkerApproved(db, {
        workerId: agentId,
        deckId: s.deck_id,
        userId: access.user.id,
        cli: cli ?? 'codex',
        ...(sessionMode ? { sessionMode } : {}),
      });
    }

    await db.query(`
      UPDATE agent_connect_sessions
      SET status='READY', credential_id=$1, token=$2, slide_ids=$3, created_by=$4
      WHERE id=$5
    `, [agentId, rawToken, normalizedSlides ? JSON.stringify(normalizedSlides) : null, access.user.id, s.id]);

    if (s.ticket_id) {
      await db.query("UPDATE agent_connect_tickets SET status='ready' WHERE id=$1", [s.ticket_id]);
    }

    await db.query("INSERT INTO events(deck_id,kind,actor,data) VALUES($1,'agent.connected',$2,$3)", [
      s.deck_id,
      access.actor,
      {
        agentId,
        agentName: s.agent_name,
        bindingCode: s.binding_code,
        purpose,
        ...(cli ? { cli } : {}),
        ...(sessionMode ? { sessionMode } : {}),
      }
    ]);

    return {
      id: s.id,
      bindingCode: s.binding_code,
      agentName: s.agent_name,
      deckId: s.deck_id,
      deckTitle: deckRow.title,
      status: 'READY',
      slideIds: normalizedSlides,
      purpose,
      ...(cli ? { cli } : {}),
      expiresAt: s.expires_at,
      mcpUrl: `http://127.0.0.1:${process.env.API_PORT ?? 3001}/mcp`
    };
  });
}

export async function claimConnectSession(
  sessionId: string,
  deviceSecret: string,
): Promise<{
  status: string;
  token?: string;
  agentId?: string;
  mcpUrl?: string;
  agentName?: string;
  deckId?: string;
  slideIds?: string[] | null;
  purpose?: ConnectPurpose;
  cli?: WorkerCli;
}> {
  return transaction(async db => {
    // Non-locking lookup of immutable `(id, deck_id, ticket_id)` so we strictly lock `decks` -> `ticket` -> `session`
    const pre = (
      await db.query<{ id: string; deck_id: string; ticket_id: string | null }>(
        'SELECT id, deck_id, ticket_id FROM agent_connect_sessions WHERE id=$1',
        [sessionId],
      )
    ).rows[0];
    if (!pre) throw new DocumentError(404, 'CONNECT_NOT_FOUND', '连接会话不存在');

    const lockedDeck = await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE', [pre.deck_id]);
    if (!lockedDeck.rowCount) throw new DocumentError(404, 'CONNECT_NOT_FOUND', '连接会话不存在');

    const tRow = pre.ticket_id
      ? (
          await db.query<{ status: ConnectTicketStatus; expires_at: Date }>(
            'SELECT status, expires_at FROM agent_connect_tickets WHERE id=$1 AND deck_id=$2 FOR UPDATE',
            [pre.ticket_id, pre.deck_id],
          )
        ).rows[0]
      : null;

    const { rows } = await db.query(
      'SELECT * FROM agent_connect_sessions WHERE id=$1 AND deck_id=$2 FOR UPDATE',
      [sessionId, pre.deck_id],
    );
    if (!rows[0]) throw new DocumentError(404, 'CONNECT_NOT_FOUND', '连接会话不存在');
    const s = rows[0];
    if (s.device_secret_hash && !matches(hash(deviceSecret), s.device_secret_hash)) {
      throw new DocumentError(403, 'FORBIDDEN', '设备密钥不匹配');
    }
    if (new Date(s.expires_at).getTime() <= Date.now()) {
      await db.query('UPDATE agent_connect_sessions SET status=\'EXPIRED\', token=NULL WHERE id=$1', [sessionId]);
      if (s.ticket_id) {
        await db.query("UPDATE agent_connect_tickets SET status='expired' WHERE id=$1 AND status IN ('waiting','pending','ready')", [s.ticket_id]);
      }
      return { status: 'EXPIRED' };
    }
    if (s.ticket_id) {
      if (!tRow || tRow.status === 'cancelled') {
        await db.query("UPDATE agent_connect_sessions SET status='REJECTED', token=NULL WHERE id=$1", [sessionId]);
        return { status: 'REJECTED' };
      }
      if (tRow.status === 'expired' || tRow.expires_at.getTime() <= Date.now()) {
        await db.query("UPDATE agent_connect_sessions SET status='EXPIRED', token=NULL WHERE id=$1", [sessionId]);
        await db.query("UPDATE agent_connect_tickets SET status='expired' WHERE id=$1", [s.ticket_id]);
        return { status: 'EXPIRED' };
      }
    }
    if (s.status === 'READY') {
      if (s.credential_id) {
        const credRow = (
          await db.query<{ revoked: boolean; execution_active: boolean }>(
            'SELECT revoked, execution_active FROM agent_credentials WHERE id=$1',
            [s.credential_id],
          )
        ).rows[0];
        if (!credRow || credRow.revoked || !credRow.execution_active || !s.token) {
          await db.query("UPDATE agent_connect_sessions SET status='REJECTED', token=NULL WHERE id=$1", [sessionId]);
          if (s.ticket_id) {
            await db.query("UPDATE agent_connect_tickets SET status='cancelled' WHERE id=$1", [s.ticket_id]);
          }
          throw new DocumentError(410, 'CONNECT_REVOKED', '该 Agent 连接授权已被撤销');
        }
      }
      const claimedToken = s.token as string;
      const purpose: ConnectPurpose = s.purpose === 'worker' ? 'worker' : 'mcp';
      const cli: WorkerCli | undefined = s.cli ?? (purpose === 'worker' ? 'codex' : undefined);
      await db.query('UPDATE agent_connect_sessions SET status=\'CONNECTED\', token=NULL WHERE id=$1', [sessionId]);
      if (s.ticket_id) {
        await db.query("UPDATE agent_connect_tickets SET status='connected' WHERE id=$1", [s.ticket_id]);
      }
      return {
        status: 'CONNECTED',
        token: claimedToken,
        agentId: s.credential_id ?? undefined,
        mcpUrl: `http://127.0.0.1:${process.env.API_PORT ?? 3001}/mcp`,
        agentName: s.agent_name,
        deckId: s.deck_id,
        slideIds: s.slide_ids,
        purpose,
        ...(cli ? { cli } : {}),
      };
    }
    return { status: s.status };
  });
}
