import { z } from 'zod';
import { DocumentError, idSchema, type Deck } from '@suslide/document';
import { assertAsset, assertDeck, canEdit, type Access } from './auth.ts';
import { uploadImageAsset } from './assets.ts';
import { getDeck, pool } from './store.ts';

export const OPENAI_IMAGES_GENERATIONS_URL = 'https://api.openai.com/v1/images/generations' as const;
export const OPENAI_IMAGES_DEFAULT_MODEL = 'gpt-image-1' as const;
export const LOCAL_OWNER_USER_ID = 'local-editor' as const;
export const AI_IMAGE_USAGE_BOUNDARY =
  '仅用于概念示意或版面视觉插图，须保留 AI 生成来源标注，严禁冒充真实摄影、实验观测或第三方权威数据图';

function isValidHttpsUrl(raw: string, allowedHosts?: readonly string[]): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    if (allowedHosts && !allowedHosts.includes(parsed.hostname.toLowerCase())) return false;
    return true;
  } catch {
    return false;
  }
}

export const assetProvenanceSchema = z.object({
  kind: z.enum(['deck', 'upload', 'wikimedia', 'ai']),
  title: z.string().trim().max(240).optional(),
  author: z.string().trim().max(240).optional(),
  license: z.string().trim().max(120).optional(),
  licenseUrl: z
    .string()
    .trim()
    .max(400)
    .refine(u => isValidHttpsUrl(u), '仅允许有效的 HTTPS 许可协议链接')
    .optional(),
  sourceUrl: z
    .string()
    .trim()
    .max(500)
    .refine(
      u => isValidHttpsUrl(u, ['commons.wikimedia.org', 'upload.wikimedia.org']),
      '外部素材链接仅允许 Wikimedia Commons 固定域名',
    )
    .optional(),
  attributionText: z.string().trim().min(1).max(600).optional(),
  provider: z.string().trim().max(120).optional(),
  model: z.string().trim().max(80).optional(),
  promptSummary: z.string().trim().max(240).optional(),
  usageBoundary: z.string().trim().max(300).optional(),
});
export type AssetProvenance = z.infer<typeof assetProvenanceSchema>;

export const saveAssetProvenanceInputSchema = z.object({
  assetId: idSchema,
  provenance: assetProvenanceSchema,
});

export const aiImageGenerateInputSchema = z.object({
  prompt: z.string().trim().min(4, '请输入至少 4 个字符的插图描述').max(1000, '插图描述不超过 1000 个字符'),
  size: z.enum(['1024x1024', '1536x1024', '1024x1536']).default('1024x1024'),
  confirmed: z.boolean(),
});
export type AiImageGenerateInput = z.input<typeof aiImageGenerateInputSchema>;

export type DeckAssetLocation = {
  kind: 'slide' | 'logo';
  slideId?: string;
  slideNumber?: number;
  slideTitle?: string;
  objectId?: string;
  objectName: string;
  officeFallback?: boolean;
};

export type DeckAssetUsageGroup = {
  assetId: string;
  isReusableOriginal: boolean;
  locations: DeckAssetLocation[];
  inferredSources: string[];
};

export type AiImageCapability = {
  enabled: boolean;
  configured: boolean;
  authorized: boolean;
  endpoint: typeof OPENAI_IMAGES_GENERATIONS_URL;
  model: typeof OPENAI_IMAGES_DEFAULT_MODEL;
  reason: string;
  usageBoundary: string;
};

export type DeckAssetCatalogItem = {
  assetId: string;
  name: string;
  mime: string;
  byteLength: number;
  createdAt: string;
  isReusableOriginal: boolean;
  locations: DeckAssetLocation[];
  inferredSources: string[];
  provenance: AssetProvenance | null;
};

/**
 * Strictly read ONLY the dedicated SUSLIDE_IMAGE_API_KEY configured by the local administrator.
 * Never fall back to Codex, OPENAI_API_KEY, SUSLIDE_AGENT_TOKEN, or any other credential.
 */
export function readDedicatedImageApiKey(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.SUSLIDE_IMAGE_API_KEY ?? env.MAPPT_IMAGE_API_KEY;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isLocalOwnerEditorAccess(access: Access | undefined): access is Access {
  return Boolean(
    access &&
      access.user.id === LOCAL_OWNER_USER_ID &&
      access.actor.role === 'editor' &&
      !access.agent,
  );
}

export function getAiImageCapability(options: {
  env?: Record<string, string | undefined>;
  canEdit?: boolean;
  userId?: string;
  isAgent?: boolean;
} = {}): AiImageCapability {
  const configured = Boolean(readDedicatedImageApiKey(options.env));
  const isLocalOwner = options.userId === LOCAL_OWNER_USER_ID && !options.isAgent;
  const editable = options.canEdit ?? true;
  if (!isLocalOwner) {
    return {
      enabled: false,
      configured,
      authorized: false,
      endpoint: OPENAI_IMAGES_GENERATIONS_URL,
      model: OPENAI_IMAGES_DEFAULT_MODEL,
      reason: '未获授权：本机管理员配置的 AI 插图计费额度仅限本机所有者（local-editor）在可编辑文稿中使用，其他注册账号不可调用',
      usageBoundary: AI_IMAGE_USAGE_BOUNDARY,
    };
  }
  if (!editable) {
    return {
      enabled: false,
      configured,
      authorized: false,
      endpoint: OPENAI_IMAGES_GENERATIONS_URL,
      model: OPENAI_IMAGES_DEFAULT_MODEL,
      reason: '当前账号对本篇文稿无编辑授权，不可启用 AI 专属插图生成',
      usageBoundary: AI_IMAGE_USAGE_BOUNDARY,
    };
  }
  if (!configured) {
    return {
      enabled: false,
      configured: false,
      authorized: true,
      endpoint: OPENAI_IMAGES_GENERATIONS_URL,
      model: OPENAI_IMAGES_DEFAULT_MODEL,
      reason: '未启用：需本机管理员显式配置独立环境变量 SUSLIDE_IMAGE_API_KEY（仅限本机所有者使用，系统禁止套用 Codex 或其他凭证）',
      usageBoundary: AI_IMAGE_USAGE_BOUNDARY,
    };
  }
  return {
    enabled: true,
    configured: true,
    authorized: true,
    endpoint: OPENAI_IMAGES_GENERATIONS_URL,
    model: OPENAI_IMAGES_DEFAULT_MODEL,
    reason: '本机已配置独立 SUSLIDE_IMAGE_API_KEY；仅限本机所有者本人输入提示词并点击确认后通过固定地址生成单张图片',
    usageBoundary: AI_IMAGE_USAGE_BOUNDARY,
  };
}

const sourceOrCaptionPattern = /^(?:数据来源|资料来源|来源|出处|参考|图片来源|图\s*\d+|fig(?:ure)?\.?\s*\d+|source\s*[:：])/i;

export function collectDeckImageUsages(deck: Deck): DeckAssetUsageGroup[] {
  const map = new Map<string, DeckAssetUsageGroup>();
  const ensureGroup = (assetId: string): DeckAssetUsageGroup => {
    let existing = map.get(assetId);
    if (!existing) {
      existing = { assetId, isReusableOriginal: false, locations: [], inferredSources: [] };
      map.set(assetId, existing);
    }
    return existing;
  };

  if (deck.logo?.assetId) {
    const group = ensureGroup(deck.logo.assetId);
    group.isReusableOriginal = true;
    group.locations.push({
      kind: 'logo',
      slideId: deck.slides[0]?.id,
      slideNumber: deck.slides[0] ? 1 : undefined,
      slideTitle: deck.slides[0]?.name,
      objectName: '整稿品牌 Logo',
    });
  }

  deck.slides.forEach((slide, idx) => {
    const slideSources: string[] = [];
    for (const el of slide.elements) {
      if (el.hidden || el.type !== 'text') continue;
      const txt = el.text.trim().replace(/\s+/g, ' ');
      if (!txt) continue;
      if (el.geometry.y >= 625 || sourceOrCaptionPattern.test(txt)) {
        if (!slideSources.includes(txt)) slideSources.push(txt.slice(0, 240));
      }
    }

    for (const el of slide.elements) {
      if (el.hidden || el.type !== 'image' || !el.assetId) continue;
      const group = ensureGroup(el.assetId);
      const isFallback = Boolean(el.officeFallback);
      if (!isFallback) group.isReusableOriginal = true;
      group.locations.push({
        kind: 'slide',
        slideId: slide.id,
        slideNumber: idx + 1,
        slideTitle: slide.name,
        objectId: el.id,
        objectName: el.name,
        ...(isFallback ? { officeFallback: true } : {}),
      });
      for (const hint of slideSources) {
        if (!group.inferredSources.includes(hint)) group.inferredSources.push(hint);
      }
    }
  });

  return [...map.values()];
}

export async function initializeAssetLibrary() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS asset_provenance (
      asset_id text PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
      deck_id text REFERENCES decks(id) ON DELETE SET NULL,
      created_by text NOT NULL,
      record jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS asset_provenance_deck ON asset_provenance(deck_id, created_at DESC);
  `);
}

export type AssetOwnershipSnapshot = {
  assetDeckId: string | null;
  provenanceDeckId: string | null;
  existingProvenance: AssetProvenance | null;
};

export type RecordDeckAssetProvenanceDeps = {
  assertEditDeck?: (deckId: string, access: Access) => Promise<void>;
  assertReadAsset?: (assetId: string, access: Access) => Promise<void>;
  loadAssetOwnership?: (assetId: string) => Promise<AssetOwnershipSnapshot | null>;
  writeClientProvenance?: (
    assetId: string,
    deckId: string,
    actorId: string,
    provenance: AssetProvenance,
  ) => Promise<boolean>;
};

async function insertServerAiProvenanceRow(
  assetId: string,
  deckId: string,
  actorId: string,
  provenance: AssetProvenance,
) {
  const res = await pool.query(
    `INSERT INTO asset_provenance(asset_id, deck_id, created_by, record)
     SELECT a.id, $2, $3, $4::jsonb
     FROM assets a
     WHERE a.id = $1 AND a.deck_id = $2
     ON CONFLICT (asset_id) DO NOTHING`,
    [assetId, deckId, actorId, JSON.stringify(provenance)],
  );
  if ((res.rowCount ?? 0) === 0) {
    throw new DocumentError(409, 'PROVENANCE_CONFLICT', '无法写入服务端 AI 插图原始署名');
  }
}

async function writeGuardedClientProvenanceRow(
  assetId: string,
  deckId: string,
  actorId: string,
  provenance: AssetProvenance,
): Promise<boolean> {
  const res = await pool.query(
    `INSERT INTO asset_provenance(asset_id, deck_id, created_by, record)
     SELECT a.id, $2, $3, $4::jsonb
     FROM assets a
     WHERE a.id = $1 AND a.deck_id = $2
     ON CONFLICT (asset_id) DO UPDATE
       SET record = EXCLUDED.record
     WHERE asset_provenance.deck_id = EXCLUDED.deck_id
       AND COALESCE(asset_provenance.record->>'kind', '') <> 'ai'`,
    [assetId, deckId, actorId, JSON.stringify(provenance)],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function recordDeckAssetProvenance(
  deckId: string,
  rawInput: unknown,
  access: Access | undefined,
  deps: RecordDeckAssetProvenanceDeps = {},
) {
  if (!access || access.actor.role !== 'editor' || access.agent) {
    throw new DocumentError(403, 'FORBIDDEN', '仅限具有编辑权限的用户记录素材来源');
  }
  const verifyEditDeck =
    deps.assertEditDeck ??
    (async (targetDeckId, acc) => {
      await assertDeck(pool, targetDeckId, acc, 'edit');
    });
  await verifyEditDeck(deckId, access);

  if ((rawInput as { provenance?: { kind?: unknown } })?.provenance?.kind === 'ai') {
    throw new DocumentError(
      403,
      'AI_PROVENANCE_PROTECTED',
      'AI 插图来源仅由服务端生成流程自动签发，禁止客户端伪造或改写',
    );
  }
  const { assetId, provenance } = saveAssetProvenanceInputSchema.parse(rawInput);
  if (provenance.kind === 'ai') {
    throw new DocumentError(
      403,
      'AI_PROVENANCE_PROTECTED',
      'AI 插图来源仅由服务端生成流程自动签发，禁止客户端伪造或改写',
    );
  }

  const verifyReadAsset =
    deps.assertReadAsset ??
    (async (targetAssetId, acc) => {
      await assertAsset(pool, targetAssetId, acc);
    });
  await verifyReadAsset(assetId, access);

  const loadOwnership =
    deps.loadAssetOwnership ??
    (async (targetAssetId: string): Promise<AssetOwnershipSnapshot | null> => {
      const { rows } = await pool.query<{
        asset_deck_id: string | null;
        provenance_deck_id: string | null;
        existing_provenance: AssetProvenance | null;
      }>(
        `SELECT a.deck_id AS asset_deck_id,
                p.deck_id AS provenance_deck_id,
                p.record AS existing_provenance
         FROM assets a
         LEFT JOIN asset_provenance p ON p.asset_id = a.id
         WHERE a.id = $1`,
        [targetAssetId],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        assetDeckId: row.asset_deck_id,
        provenanceDeckId: row.provenance_deck_id,
        existingProvenance: row.existing_provenance ?? null,
      };
    });

  const ownership = await loadOwnership(assetId);
  if (!ownership) {
    throw new DocumentError(404, 'ASSET_NOT_FOUND', '图片不存在');
  }
  if (
    ownership.assetDeckId !== deckId ||
    (ownership.provenanceDeckId !== null && ownership.provenanceDeckId !== deckId)
  ) {
    throw new DocumentError(
      403,
      'ASSET_DECK_MISMATCH',
      '该图片素材不属于当前文稿，禁止跨文稿写入或覆盖原素材署名',
    );
  }
  if (ownership.existingProvenance?.kind === 'ai') {
    throw new DocumentError(
      403,
      'AI_PROVENANCE_PROTECTED',
      '服务端生成的 AI 插图真实署名受保护，禁止改为普通来源或覆盖',
    );
  }

  const writeFn = deps.writeClientProvenance ?? writeGuardedClientProvenanceRow;
  const written = await writeFn(assetId, deckId, access.actor.id, provenance);
  if (!written) {
    throw new DocumentError(
      403,
      'PROVENANCE_WRITE_DENIED',
      '该素材不属于当前文稿或包含受保护的服务端 AI 署名，禁止覆盖',
    );
  }
  return { assetId, provenance };
}

export async function listDeckAssetLibrary(
  deckId: string,
  access: Access,
  env: Record<string, string | undefined> = process.env,
): Promise<{ assets: DeckAssetCatalogItem[]; aiIllustration: AiImageCapability }> {
  const permissions = await assertDeck(pool, deckId, access, 'read');
  const deck = await getDeck(deckId, access);
  const usages = collectDeckImageUsages(deck);
  const usageById = new Map(usages.map(u => [u.assetId, u]));
  const referencedIds = usages.map(u => u.assetId);

  const { rows } = await pool.query<{
    id: string;
    name: string;
    mime: string;
    bytes: number;
    created_at: Date;
    provenance: AssetProvenance | null;
  }>(
    `SELECT a.id, a.name, a.mime, octet_length(a.data) AS bytes, a.created_at, p.record AS provenance
     FROM assets a
     LEFT JOIN asset_provenance p ON p.asset_id = a.id
     WHERE a.deck_id = $1 OR a.id = ANY($2::text[])
     ORDER BY a.created_at DESC
     LIMIT 120`,
    [deckId, referencedIds],
  );

  const items: DeckAssetCatalogItem[] = [];
  for (const row of rows) {
    const usage = usageById.get(row.id);
    const isReusableOriginal = usage ? usage.isReusableOriginal : true;
    items.push({
      assetId: row.id,
      name: row.name,
      mime: row.mime,
      byteLength: Number(row.bytes),
      createdAt: row.created_at.toISOString(),
      isReusableOriginal,
      locations: usage?.locations ?? [],
      inferredSources: usage?.inferredSources ?? [],
      provenance: row.provenance ?? null,
    });
  }

  return {
    assets: items,
    aiIllustration: getAiImageCapability({
      env,
      canEdit: canEdit(permissions.role),
      userId: access.user.id,
      isAgent: Boolean(access.agent) || access.actor.role !== 'editor',
    }),
  };
}

function detectImageMimeFromBase64(b64: string): 'image/png' | 'image/jpeg' {
  const head = Buffer.from(b64.slice(0, 32), 'base64');
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return 'image/png';
  }
  if (head.length >= 3 && head[0] === 255 && head[1] === 216 && head[2] === 255) {
    return 'image/jpeg';
  }
  throw new DocumentError(422, 'INVALID_AI_IMAGE', '图像生成服务未返回受支持的 PNG 或 JPEG 数据');
}

export type GenerateAiIllustrationDeps = {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof globalThis.fetch;
  assertEditAccess?: (deckId: string, access: Access) => Promise<void>;
  storeAsset?: (
    value: { name: string; mime: 'image/png' | 'image/jpeg'; data: string },
    access: Access,
    deckId: string,
  ) => Promise<{ id: string; name: string; mime: string; width: number; height: number; byteLength: number }>;
  saveProvenance?: (assetId: string, deckId: string, actorId: string, provenance: AssetProvenance) => Promise<void>;
};

export async function generateAiIllustrationForDeck(
  deckId: string,
  rawInput: unknown,
  access: Access | undefined,
  deps: GenerateAiIllustrationDeps = {},
) {
  if (!access || access.actor.role !== 'editor' || access.agent) {
    throw new DocumentError(
      403,
      'FORBIDDEN',
      '未获授权：仅限本机所有者本人发起 AI 插图生成，禁止 Agent 自动调用',
    );
  }
  if (!isLocalOwnerEditorAccess(access)) {
    throw new DocumentError(
      403,
      'FORBIDDEN',
      '未获授权：本机管理员配置的图片计费额度仅限本机所有者（local-editor）使用，其他注册账号不可调用',
    );
  }
  const verifyEdit = deps.assertEditAccess ?? (async (targetDeckId, acc) => {
    await assertDeck(pool, targetDeckId, acc, 'edit');
  });
  await verifyEdit(deckId, access);

  const env = deps.env ?? process.env;
  const apiKey = readDedicatedImageApiKey(env);
  if (!apiKey) {
    throw new DocumentError(
      503,
      'AI_IMAGE_DISABLED',
      'AI 专属插图未启用：需本机管理员显式配置独立环境变量 SUSLIDE_IMAGE_API_KEY（禁止套用 Codex 或其他模型凭证）',
    );
  }

  const input = aiImageGenerateInputSchema.parse(rawInput);
  if (input.confirmed !== true) {
    throw new DocumentError(
      422,
      'CONFIRMATION_REQUIRED',
      '生成前需由用户本人点击确认提示词外发范围及 AI 插图使用边界',
    );
  }

  const fetchFn = deps.fetchImpl ?? globalThis.fetch;
  let response: Response;
  try {
    response = await fetchFn(OPENAI_IMAGES_GENERATIONS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: OPENAI_IMAGES_DEFAULT_MODEL,
        prompt: input.prompt,
        n: 1,
        size: input.size,
      }),
      signal: AbortSignal.timeout(45_000),
    });
  } catch {
    throw new DocumentError(502, 'AI_IMAGE_UPSTREAM_ERROR', '连接固定 OpenAI 图像生成接口失败，请检查网络或稍后重试');
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new DocumentError(502, 'AI_IMAGE_UPSTREAM_ERROR', 'OpenAI 图像接口返回了无法解析的响应');
  }

  if (!response.ok) {
    const upstreamMsg =
      typeof (payload as { error?: { message?: unknown } })?.error?.message === 'string'
        ? ((payload as { error: { message: string } }).error.message).replace(/sk-[A-Za-z0-9_-]+/g, '[REDACTED]').slice(0, 160)
        : `HTTP ${response.status}`;
    throw new DocumentError(502, 'AI_IMAGE_UPSTREAM_ERROR', `AI 图像生成失败（${upstreamMsg}）`);
  }

  const items = (payload as { data?: unknown })?.data;
  if (!Array.isArray(items) || items.length !== 1) {
    throw new DocumentError(502, 'AI_IMAGE_UPSTREAM_ERROR', 'OpenAI 图像接口未按单张约束返回图像数据');
  }
  const b64 = (items[0] as { b64_json?: unknown })?.b64_json;
  if (typeof b64 !== 'string' || !b64.trim()) {
    throw new DocumentError(
      502,
      'AI_IMAGE_UPSTREAM_ERROR',
      'OpenAI 图像接口未返回内联 base64 图像数据（出于安全边界禁止跟随外部临时下载链接）',
    );
  }

  const cleanedB64 = b64.replace(/^data:image\/(?:png|jpe?g);base64,/i, '').replace(/\s+/g, '');
  const mime = detectImageMimeFromBase64(cleanedB64);
  const safeLabel = input.prompt.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 32) || '概念插图';
  const storeFn = deps.storeAsset ?? ((val, acc, dId) => uploadImageAsset(val, acc, dId));
  const stored = await storeFn(
    {
      name: `AI插图 · ${safeLabel}`,
      mime,
      data: cleanedB64,
    },
    access,
    deckId,
  );

  const provenance: AssetProvenance = {
    kind: 'ai',
    title: `AI 专属插图：${safeLabel}`,
    provider: 'OpenAI /v1/images/generations',
    model: OPENAI_IMAGES_DEFAULT_MODEL,
    promptSummary: input.prompt.slice(0, 200),
    attributionText: '来源：AI 生成概念示意插图（OpenAI Images，非真实实拍或实验原始图像）',
    usageBoundary: AI_IMAGE_USAGE_BOUNDARY,
  };

  const recordFn = deps.saveProvenance ?? insertServerAiProvenanceRow;
  await recordFn(stored.id, deckId, access.actor.id, provenance);

  return {
    asset: stored,
    provenance,
    endpoint: OPENAI_IMAGES_GENERATIONS_URL,
  };
}
