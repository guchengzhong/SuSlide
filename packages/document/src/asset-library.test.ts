import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  defaultLogoBox,
  defaultStyle,
  dependenciesFor,
  DocumentError,
  makeElement,
  newDeck,
  type Operation,
} from './index.ts';
import {
  AI_IMAGE_USAGE_BOUNDARY,
  assetProvenanceSchema,
  collectDeckImageUsages,
  generateAiIllustrationForDeck,
  getAiImageCapability,
  LOCAL_OWNER_USER_ID,
  OPENAI_IMAGES_DEFAULT_MODEL,
  OPENAI_IMAGES_GENERATIONS_URL,
  readDedicatedImageApiKey,
  recordDeckAssetProvenance,
  type AssetOwnershipSnapshot,
  type AssetProvenance,
  type DeckAssetCatalogItem,
} from '../../../apps/api/src/asset-library.ts';
import type { Access } from '../../../apps/api/src/auth.ts';
import {
  buildWikimediaSearchUrl,
  downloadWikimediaCommonsImageFile,
  formatAgentAssetPromptSnippet,
  isAllowedCommonsOpenLicense,
  mergeDeckAssetsForPanel,
  parseWikimediaSearchResponse,
  searchWikimediaCommons,
  WIKIMEDIA_COMMONS_API_URL,
} from '../../../apps/web/src/wikimediaCommons.ts';

const VALID_1X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

const localOwnerAccess: Access = {
  user: {
    id: LOCAL_OWNER_USER_ID,
    username: 'local-owner',
    name: '本地用户',
    defaultWorkspaceId: 'workspace_local',
  },
  actor: {
    id: LOCAL_OWNER_USER_ID,
    name: '本地用户',
    role: 'editor',
  },
};

const registeredWorkspaceOwnerAccess: Access = {
  user: {
    id: 'user_registered_1',
    username: 'alice',
    name: 'Alice',
    defaultWorkspaceId: 'workspace_alice',
  },
  actor: {
    id: 'user_registered_1',
    name: 'Alice',
    role: 'editor',
  },
};

const agentAccess: Access = {
  user: localOwnerAccess.user,
  actor: {
    id: 'codex',
    name: 'Codex',
    role: 'agent',
  },
  agent: {
    id: 'codex',
    slideIds: null,
  },
};

test('素材面板：收集当前文稿可复用原图、推断页面来源、保留定位并生成含出处的 Agent 引用指令', () => {
  const seed = newDeck('deck_assets_1', '固态电池界面研究', 'slide_1');
  const ops: Operation[] = [
    {
      type: 'setLogo',
      logo: {
        assetId: 'asset_brand_logo',
        box: defaultLogoBox,
        opacity: 1,
        showOnFirstSlide: true,
      },
    },
    {
      type: 'addElement',
      slideId: 'slide_1',
      element: makeElement({
        id: 'img_sem',
        type: 'image',
        name: '电镜截面原图',
        assetId: 'asset_sem_orig',
        geometry: { x: 80, y: 120, width: 520, height: 360, rotation: 0 },
      }),
    },
    {
      type: 'addElement',
      slideId: 'slide_1',
      element: makeElement({
        id: 'img_office_preview',
        type: 'image',
        name: '遗留 SmartArt 预览',
        assetId: 'asset_office_fallback',
        officeFallback: 'SmartArt 兼容预览位图',
        geometry: { x: 660, y: 120, width: 420, height: 280, rotation: 0 },
      }),
    },
    {
      type: 'addElement',
      slideId: 'slide_1',
      element: makeElement({
        id: 'txt_source',
        type: 'text',
        name: '底部来源',
        text: '来源：材料电镜中心 #SEM-2026-04',
        geometry: { x: 80, y: 642, width: 620, height: 32, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 12 },
      }),
    },
  ];
  const deck = applyBatch(seed, {
    idempotencyKey: 'seed_assets',
    ops,
    readSet: dependenciesFor(seed, ops),
  }).deck;

  const usages = collectDeckImageUsages(deck);
  assert.equal(usages.length, 3);
  const semUsage = usages.find(u => u.assetId === 'asset_sem_orig');
  assert.ok(semUsage);
  assert.equal(semUsage.isReusableOriginal, true);
  assert.deepEqual(semUsage.inferredSources, ['来源：材料电镜中心 #SEM-2026-04']);
  assert.equal(semUsage.locations[0]?.slideId, 'slide_1');
  assert.equal(semUsage.locations[0]?.objectId, 'img_sem');

  const fallbackUsage = usages.find(u => u.assetId === 'asset_office_fallback');
  assert.ok(fallbackUsage);
  assert.equal(fallbackUsage.isReusableOriginal, false);

  const serverItems: DeckAssetCatalogItem[] = [
    {
      assetId: 'asset_wikimedia_imported',
      name: 'Solid electrolyte crystal.jpg',
      mime: 'image/jpeg',
      byteLength: 184_320,
      createdAt: '2026-12-16T10:00:00.000Z',
      isReusableOriginal: true,
      locations: [],
      inferredSources: [],
      provenance: {
        kind: 'wikimedia',
        title: 'Solid electrolyte crystal',
        author: 'Dr. Jane Doe',
        license: 'CC BY-SA 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        sourceUrl: 'https://commons.wikimedia.org/wiki/File:Solid_electrolyte_crystal.jpg',
        attributionText:
          '来源：Wikimedia Commons《Solid electrolyte crystal》，作者：Dr. Jane Doe，许可：CC BY-SA 4.0（https://commons.wikimedia.org/wiki/File:Solid_electrolyte_crystal.jpg）',
      },
    },
  ];

  const merged = mergeDeckAssetsForPanel(deck, serverItems);
  assert.equal(merged.length, 4);
  // Reusable originals sort ahead of Office compatibility fallback previews
  assert.equal(merged[merged.length - 1]?.assetId, 'asset_office_fallback');
  assert.equal(merged[merged.length - 1]?.isReusableOriginal, false);

  const semView = merged.find(item => item.assetId === 'asset_sem_orig');
  assert.ok(semView);
  assert.equal(semView.attributionOrSource, '来源：材料电镜中心 #SEM-2026-04');
  assert.match(
    formatAgentAssetPromptSnippet(semView),
    /assetId: "asset_sem_orig".*材料电镜中心 #SEM-2026-04/,
  );

  const aiSnippet = formatAgentAssetPromptSnippet({
    assetId: 'asset_ai_demo',
    name: 'AI插图 · 晶格示意',
    originKind: 'ai',
    attributionOrSource: '来源：AI 生成概念示意插图',
  });
  assert.match(aiSnippet, /assetId: "asset_ai_demo"/);
  assert.match(aiSnippet, /请勿描述为实拍或实验原图/);
});

test('Wikimedia Commons：固定地址显式关键词检索、开放许可过滤与明确选用后 PNG/JPEG 下载校验', async () => {
  assert.throws(() => buildWikimediaSearchUrl('   '), /明确的搜索关键词/);
  const searchUrl = new URL(buildWikimediaSearchUrl('solid state battery', 8));
  assert.equal(`${searchUrl.origin}${searchUrl.pathname}`, WIKIMEDIA_COMMONS_API_URL);
  assert.equal(searchUrl.searchParams.get('gsrsearch'), 'solid state battery filetype:bitmap');

  assert.equal(isAllowedCommonsOpenLicense('CC BY-SA 4.0'), true);
  assert.equal(isAllowedCommonsOpenLicense('CC0'), true);
  assert.equal(isAllowedCommonsOpenLicense('Public domain'), true);
  assert.equal(isAllowedCommonsOpenLicense('CC BY-NC 4.0'), false);
  assert.equal(isAllowedCommonsOpenLicense('CC BY-ND 3.0'), false);
  assert.equal(isAllowedCommonsOpenLicense('CC BY 4.0', 'true'), false);

  const mockedCommonsPayload = {
    query: {
      pages: {
        '101': {
          pageid: 101,
          title: 'File:Solid_state_electrolyte_SEM.png',
          imageinfo: [
            {
              url: 'https://upload.wikimedia.org/wikipedia/commons/a/a1/Solid_state_electrolyte_SEM.png',
              thumburl:
                'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Solid_state_electrolyte_SEM.png/1280px-Solid_state_electrolyte_SEM.png',
              descriptionurl: 'https://commons.wikimedia.org/wiki/File:Solid_state_electrolyte_SEM.png',
              mime: 'image/png',
              size: 420_000,
              width: 1600,
              height: 1000,
              extmetadata: {
                Artist: { value: '<a href="https://commons.wikimedia.org/wiki/User:JLab">Dr. Jane Doe</a>' },
                LicenseShortName: { value: 'CC BY-SA 4.0' },
                LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0/' },
              },
            },
          ],
        },
        '102': {
          pageid: 102,
          title: 'File:Non_commercial_sample.jpg',
          imageinfo: [
            {
              url: 'https://upload.wikimedia.org/wikipedia/commons/b/b2/Non_commercial_sample.jpg',
              descriptionurl: 'https://commons.wikimedia.org/wiki/File:Non_commercial_sample.jpg',
              mime: 'image/jpeg',
              size: 200_000,
              width: 1200,
              height: 800,
              extmetadata: {
                Artist: { value: 'Author B' },
                LicenseShortName: { value: 'CC BY-NC 4.0' },
              },
            },
          ],
        },
        '103': {
          pageid: 103,
          title: 'File:External_untrusted_host.png',
          imageinfo: [
            {
              url: 'https://evil.example.com/External_untrusted_host.png',
              descriptionurl: 'https://commons.wikimedia.org/wiki/File:External_untrusted_host.png',
              mime: 'image/png',
              size: 120_000,
              width: 800,
              height: 600,
              extmetadata: {
                Artist: { value: 'Author C' },
                LicenseShortName: { value: 'CC0' },
              },
            },
          ],
        },
      },
    },
  };

  let requestedSearchUrl = '';
  const candidates = await searchWikimediaCommons('solid state electrolyte', async input => {
    requestedSearchUrl = String(input);
    return new Response(JSON.stringify(mockedCommonsPayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  assert.ok(requestedSearchUrl.startsWith(WIKIMEDIA_COMMONS_API_URL));
  assert.equal(candidates.length, 1);
  const chosen = candidates[0]!;
  assert.equal(chosen.author, 'Dr. Jane Doe');
  assert.equal(chosen.licenseShortName, 'CC BY-SA 4.0');
  assert.equal(chosen.descriptionUrl, 'https://commons.wikimedia.org/wiki/File:Solid_state_electrolyte_SEM.png');
  assert.match(chosen.attributionText, /Wikimedia Commons《Solid state electrolyte SEM》.*作者：Dr\. Jane Doe.*CC BY-SA 4\.0/);

  const pngBytes = new Uint8Array(Buffer.from(VALID_1X1_PNG_BASE64, 'base64'));
  const downloadedFile = await downloadWikimediaCommonsImageFile(chosen, async url => {
    assert.equal(String(url), chosen.downloadUrl);
    return new Response(pngBytes, { status: 200, headers: { 'Content-Type': 'image/png' } });
  });
  assert.equal(downloadedFile.type, 'image/png');
  assert.equal(downloadedFile.size, pngBytes.byteLength);

  await assert.rejects(
    () =>
      downloadWikimediaCommonsImageFile(
        { ...chosen, downloadUrl: 'https://example.org/not-wikimedia.png' },
        async () => new Response(pngBytes, { status: 200 }),
      ),
    /upload\.wikimedia\.org/,
  );

  await assert.rejects(
    () =>
      downloadWikimediaCommonsImageFile(
        chosen,
        async () => new Response('<svg></svg>', { status: 200 }),
      ),
    /有效的 PNG 或 JPEG/,
  );

  assert.equal(parseWikimediaSearchResponse({}).length, 0);
  assert.throws(
    () =>
      assetProvenanceSchema.parse({
        kind: 'wikimedia',
        sourceUrl: 'https://untrusted.example.com/file.png',
      }),
    /Wikimedia Commons 固定域名/,
  );
});

test('可选 AI 专属插图：仅限本机所有者 local-editor、拒绝其他注册账号、凭证隔离、确认门禁与模拟单张生成', async () => {
  // 1. Default without SUSLIDE_IMAGE_API_KEY: disabled with explicit reason; never falls back to Codex or other keys
  const otherKeysEnv = {
    OPENAI_API_KEY: 'sk-other-openai-key',
    CODEX_API_KEY: 'sk-codex-secret',
    SUSLIDE_AGENT_TOKEN: 'agent-token-xyz',
    SUSLIDE_EDITOR_TOKEN: 'editor-token-xyz',
  };
  assert.equal(readDedicatedImageApiKey(otherKeysEnv), null);
  const disabledCap = getAiImageCapability({
    env: otherKeysEnv,
    canEdit: true,
    userId: LOCAL_OWNER_USER_ID,
  });
  assert.equal(disabledCap.enabled, false);
  assert.equal(disabledCap.configured, false);
  assert.equal(disabledCap.authorized, true);
  assert.match(disabledCap.reason, /SUSLIDE_IMAGE_API_KEY/);

  // 2. Local owner enabled without leaking key; non-owner registered users & read-only/agent callers stay unauthorized
  const secretKey = 'sk-dedicated-mappt-image-key-do-not-leak';
  const enabledCap = getAiImageCapability({
    env: { SUSLIDE_IMAGE_API_KEY: secretKey },
    canEdit: true,
    userId: LOCAL_OWNER_USER_ID,
  });
  assert.equal(enabledCap.enabled, true);
  assert.equal(enabledCap.authorized, true);
  assert.equal(enabledCap.endpoint, OPENAI_IMAGES_GENERATIONS_URL);
  assert.equal(JSON.stringify(enabledCap).includes(secretKey), false);

  const registeredOwnerCap = getAiImageCapability({
    env: { SUSLIDE_IMAGE_API_KEY: secretKey },
    canEdit: true,
    userId: registeredWorkspaceOwnerAccess.user.id,
  });
  assert.equal(registeredOwnerCap.enabled, false);
  assert.equal(registeredOwnerCap.authorized, false);
  assert.match(registeredOwnerCap.reason, /local-editor|本机所有者/);

  const agentCap = getAiImageCapability({
    env: { SUSLIDE_IMAGE_API_KEY: secretKey },
    canEdit: true,
    userId: LOCAL_OWNER_USER_ID,
    isAgent: true,
  });
  assert.equal(agentCap.enabled, false);
  assert.equal(agentCap.authorized, false);

  const unauthorizedCap = getAiImageCapability({
    env: { SUSLIDE_IMAGE_API_KEY: secretKey },
    canEdit: false,
    userId: LOCAL_OWNER_USER_ID,
  });
  assert.equal(unauthorizedCap.enabled, false);
  assert.equal(unauthorizedCap.authorized, false);

  // 3. Rejects agent automatic invocation, other registered workspace owners, and read-only users before touching network
  let fetchCalls = 0;
  const unexpectedFetch: typeof globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('fetch must not be called');
  };

  await assert.rejects(
    () =>
      generateAiIllustrationForDeck(
        'deck_1',
        { prompt: '极简固态电池晶格插图', confirmed: true },
        agentAccess,
        { env: { SUSLIDE_IMAGE_API_KEY: secretKey }, fetchImpl: unexpectedFetch },
      ),
    (err: unknown) => err instanceof DocumentError && err.status === 403 && err.code === 'FORBIDDEN',
  );

  let editCheckCalledForNonOwner = false;
  await assert.rejects(
    () =>
      generateAiIllustrationForDeck(
        'deck_alice_own',
        { prompt: '极简固态电池晶格插图', confirmed: true },
        registeredWorkspaceOwnerAccess,
        {
          env: { SUSLIDE_IMAGE_API_KEY: secretKey },
          fetchImpl: unexpectedFetch,
          assertEditAccess: async () => {
            editCheckCalledForNonOwner = true;
          },
        },
      ),
    (err: unknown) =>
      err instanceof DocumentError &&
      err.status === 403 &&
      err.code === 'FORBIDDEN' &&
      /local-editor|本机所有者/.test(err.message),
  );
  assert.equal(editCheckCalledForNonOwner, false);

  await assert.rejects(
    () =>
      generateAiIllustrationForDeck(
        'deck_1',
        { prompt: '极简固态电池晶格插图', confirmed: true },
        localOwnerAccess,
        {
          env: { SUSLIDE_IMAGE_API_KEY: secretKey },
          fetchImpl: unexpectedFetch,
          assertEditAccess: async () => {
            throw new DocumentError(403, 'FORBIDDEN', '无编辑权限');
          },
        },
      ),
    (err: unknown) => err instanceof DocumentError && err.status === 403,
  );

  // 4. Rejects when SUSLIDE_IMAGE_API_KEY is unconfigured (even if OPENAI_API_KEY exists)
  await assert.rejects(
    () =>
      generateAiIllustrationForDeck(
        'deck_1',
        { prompt: '极简固态电池晶格插图', confirmed: true },
        localOwnerAccess,
        {
          env: otherKeysEnv,
          fetchImpl: unexpectedFetch,
          assertEditAccess: async () => {},
        },
      ),
    (err: unknown) => err instanceof DocumentError && err.status === 503 && err.code === 'AI_IMAGE_DISABLED',
  );

  // 5. Rejects without explicit user confirmation (confirmed: false)
  await assert.rejects(
    () =>
      generateAiIllustrationForDeck(
        'deck_1',
        { prompt: '极简固态电池晶格插图', confirmed: false },
        localOwnerAccess,
        {
          env: { SUSLIDE_IMAGE_API_KEY: secretKey },
          fetchImpl: unexpectedFetch,
          assertEditAccess: async () => {},
        },
      ),
    (err: unknown) => err instanceof DocumentError && err.status === 422 && err.code === 'CONFIRMATION_REQUIRED',
  );
  assert.equal(fetchCalls, 0);

  // 6. Local owner + editable + dedicated key + explicit confirmation -> fixed /v1/images/generations single image -> local authorized asset store + AI provenance
  let capturedUrl = '';
  let capturedAuth = '';
  let capturedBody: Record<string, unknown> | null = null;
  let storedPayload: { name: string; mime: string; data: string; deckId: string } | null = null;
  let savedProvenance: { assetId: string; deckId: string; actorId: string; provenance: AssetProvenance } | null = null;

  const result = await generateAiIllustrationForDeck(
    'deck_1',
    {
      prompt: '极简固态电解质晶格概念示意图',
      size: '1536x1024',
      confirmed: true,
    },
    localOwnerAccess,
    {
      env: { SUSLIDE_IMAGE_API_KEY: secretKey },
      assertEditAccess: async () => {},
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        const headers = init?.headers as Record<string, string>;
        capturedAuth = headers.Authorization;
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            created: 1_765_000_000,
            data: [{ b64_json: VALID_1X1_PNG_BASE64 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
      storeAsset: async (val, _acc, dId) => {
        storedPayload = { ...val, deckId: dId };
        return {
          id: 'asset_ai_generated_1',
          name: val.name,
          mime: val.mime,
          width: 1,
          height: 1,
          byteLength: Buffer.from(val.data, 'base64').byteLength,
        };
      },
      saveProvenance: async (assetId, dId, actorId, provenance) => {
        savedProvenance = { assetId, deckId: dId, actorId, provenance };
      },
    },
  );

  assert.equal(capturedUrl, OPENAI_IMAGES_GENERATIONS_URL);
  assert.equal(capturedAuth, `Bearer ${secretKey}`);
  assert.deepEqual(capturedBody, {
    model: OPENAI_IMAGES_DEFAULT_MODEL,
    prompt: '极简固态电解质晶格概念示意图',
    n: 1,
    size: '1536x1024',
  });
  assert.ok(storedPayload);
  assert.equal((storedPayload as { mime: string }).mime, 'image/png');
  assert.equal((storedPayload as { deckId: string }).deckId, 'deck_1');
  assert.equal(result.asset.id, 'asset_ai_generated_1');
  assert.equal(result.provenance.kind, 'ai');
  assert.equal(result.provenance.usageBoundary, AI_IMAGE_USAGE_BOUNDARY);
  assert.match(result.provenance.attributionText ?? '', /AI 生成概念示意插图/);
  assert.ok(savedProvenance);
  assert.equal((savedProvenance as { assetId: string }).assetId, 'asset_ai_generated_1');

  // 7. Refuses external temporary URL responses without inline b64_json and redacts any upstream key echo
  await assert.rejects(
    () =>
      generateAiIllustrationForDeck(
        'deck_1',
        { prompt: '极简固态电解质晶格概念示意图', confirmed: true },
        localOwnerAccess,
        {
          env: { SUSLIDE_IMAGE_API_KEY: secretKey },
          assertEditAccess: async () => {},
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ data: [{ url: 'https://oaidalleapiprodscus.blob.core.windows.net/temp.png' }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        },
      ),
    (err: unknown) => err instanceof DocumentError && err.code === 'AI_IMAGE_UPSTREAM_ERROR',
  );

  await assert.rejects(
    () =>
      generateAiIllustrationForDeck(
        'deck_1',
        { prompt: '极简固态电解质晶格概念示意图', confirmed: true },
        localOwnerAccess,
        {
          env: { SUSLIDE_IMAGE_API_KEY: secretKey },
          assertEditAccess: async () => {},
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ error: { message: `Invalid key ${secretKey}` } }),
              { status: 401, headers: { 'Content-Type': 'application/json' } },
            ),
        },
      ),
    (err: unknown) =>
      err instanceof DocumentError &&
      err.code === 'AI_IMAGE_UPSTREAM_ERROR' &&
      !err.message.includes(secretKey) &&
      err.message.includes('[REDACTED]'),
  );
});

test('素材署名写入保护：限定素材归属当前文稿，禁止跨文稿覆盖，禁止伪造或篡改服务端 AI 插图真实署名', async () => {
  const storeState = new Map<string, AssetOwnershipSnapshot>([
    [
      'asset_deck1_upload',
      {
        assetDeckId: 'deck_1',
        provenanceDeckId: null,
        existingProvenance: null,
      },
    ],
    [
      'asset_workspace_unscoped',
      {
        assetDeckId: null,
        provenanceDeckId: null,
        existingProvenance: null,
      },
    ],
    [
      'asset_deck1_ai',
      {
        assetDeckId: 'deck_1',
        provenanceDeckId: 'deck_1',
        existingProvenance: {
          kind: 'ai',
          title: 'AI 专属插图：晶格示意',
          provider: 'OpenAI /v1/images/generations',
          model: OPENAI_IMAGES_DEFAULT_MODEL,
          attributionText: '来源：AI 生成概念示意插图（OpenAI Images，非真实实拍或实验原始图像）',
          usageBoundary: AI_IMAGE_USAGE_BOUNDARY,
        },
      },
    ],
  ]);

  const provenanceDeps = {
    assertEditDeck: async () => {},
    assertReadAsset: async () => {},
    loadAssetOwnership: async (assetId: string) => storeState.get(assetId) ?? null,
    writeClientProvenance: async (
      assetId: string,
      deckId: string,
      _actorId: string,
      provenance: AssetProvenance,
    ) => {
      const current = storeState.get(assetId);
      if (!current || current.assetDeckId !== deckId) return false;
      if (current.provenanceDeckId !== null && current.provenanceDeckId !== deckId) return false;
      if (current.existingProvenance?.kind === 'ai') return false;
      storeState.set(assetId, {
        assetDeckId: current.assetDeckId,
        provenanceDeckId: deckId,
        existingProvenance: provenance,
      });
      return true;
    },
  };

  // 1. Current deck can record and update provenance for its own uploaded/open-license asset
  await recordDeckAssetProvenance(
    'deck_1',
    {
      assetId: 'asset_deck1_upload',
      provenance: {
        kind: 'upload',
        title: '电镜原图.png',
        attributionText: '来源：课题组原始电镜采集 #01',
      },
    },
    registeredWorkspaceOwnerAccess,
    provenanceDeps,
  );
  assert.equal(
    storeState.get('asset_deck1_upload')?.existingProvenance?.attributionText,
    '来源：课题组原始电镜采集 #01',
  );

  // 2. Another deck referencing asset_deck1_upload (readable via assertReadAsset) MUST NOT overwrite its provenance
  await assert.rejects(
    () =>
      recordDeckAssetProvenance(
        'deck_2_forked',
        {
          assetId: 'asset_deck1_upload',
          provenance: {
            kind: 'upload',
            attributionText: '来源：被其他文稿篡改的署名',
          },
        },
        registeredWorkspaceOwnerAccess,
        provenanceDeps,
      ),
    (err: unknown) => err instanceof DocumentError && err.status === 403 && err.code === 'ASSET_DECK_MISMATCH',
  );
  assert.equal(
    storeState.get('asset_deck1_upload')?.existingProvenance?.attributionText,
    '来源：课题组原始电镜采集 #01',
  );

  // 3. Unscoped workspace asset (deck_id = null) cannot be claimed/overwritten by an arbitrary deck
  await assert.rejects(
    () =>
      recordDeckAssetProvenance(
        'deck_1',
        {
          assetId: 'asset_workspace_unscoped',
          provenance: {
            kind: 'upload',
            attributionText: '来源：抢占无归属素材署名',
          },
        },
        localOwnerAccess,
        provenanceDeps,
      ),
    (err: unknown) => err instanceof DocumentError && err.status === 403 && err.code === 'ASSET_DECK_MISMATCH',
  );

  // 4. Client cannot forge AI provenance (kind: 'ai') onto a regular asset
  await assert.rejects(
    () =>
      recordDeckAssetProvenance(
        'deck_1',
        {
          assetId: 'asset_deck1_upload',
          provenance: {
            kind: 'ai',
            attributionText: '来源：伪造 AI 插图',
          },
        },
        localOwnerAccess,
        provenanceDeps,
      ),
    (err: unknown) => err instanceof DocumentError && err.status === 403 && err.code === 'AI_PROVENANCE_PROTECTED',
  );
  assert.equal(storeState.get('asset_deck1_upload')?.existingProvenance?.kind, 'upload');

  // 5. Server-issued AI provenance cannot be downgraded to ordinary upload/wikimedia/deck provenance, even on its own deck by local-editor
  await assert.rejects(
    () =>
      recordDeckAssetProvenance(
        'deck_1',
        {
          assetId: 'asset_deck1_ai',
          provenance: {
            kind: 'upload',
            attributionText: '来源：伪装成真实电镜实验实拍',
          },
        },
        localOwnerAccess,
        provenanceDeps,
      ),
    (err: unknown) => err instanceof DocumentError && err.status === 403 && err.code === 'AI_PROVENANCE_PROTECTED',
  );
  assert.equal(storeState.get('asset_deck1_ai')?.existingProvenance?.kind, 'ai');
  assert.match(
    storeState.get('asset_deck1_ai')?.existingProvenance?.attributionText ?? '',
    /AI 生成概念示意插图/,
  );
});
