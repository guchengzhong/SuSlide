import type { Deck } from '@suslide/document';
import type {
  AssetProvenance,
  DeckAssetCatalogItem,
  DeckAssetLocation,
} from '../../api/src/asset-library.ts';

export const WIKIMEDIA_COMMONS_API_URL = 'https://commons.wikimedia.org/w/api.php' as const;
export const WIKIMEDIA_UPLOAD_HOST = 'upload.wikimedia.org' as const;
export const WIKIMEDIA_WEB_HOST = 'commons.wikimedia.org' as const;
export const MAX_ASSET_IMAGE_BYTES = 5 * 1024 * 1024;

export type WikimediaCommonsCandidate = {
  pageId: number;
  title: string;
  displayTitle: string;
  author: string;
  licenseShortName: string;
  licenseUrl?: string;
  usageNotice: string;
  descriptionUrl: string;
  thumbnailUrl: string;
  downloadUrl: string;
  mime: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  attributionText: string;
};

export type MergedDeckAssetView = {
  assetId: string;
  name: string;
  mime?: string;
  byteLength?: number;
  isReusableOriginal: boolean;
  originKind: 'deck' | 'upload' | 'wikimedia' | 'ai';
  originLabel: string;
  locations: DeckAssetLocation[];
  attributionOrSource: string;
  usageBoundary?: string;
  sourceUrl?: string;
  license?: string;
  licenseUrl?: string;
  author?: string;
};

const sourceHintRegex = /^(?:数据来源|资料来源|来源|出处|参考|图片来源|图\s*\d+|fig(?:ure)?\.?\s*\d+|source\s*[:：])/i;

/**
 * Collect reusable original images directly from the current in-memory Deck and merge
 * any stored deck-scoped catalog records (including newly uploaded/imported/AI assets not yet placed on a slide).
 */
export function mergeDeckAssetsForPanel(
  deck: Deck,
  serverItems: DeckAssetCatalogItem[] = [],
): MergedDeckAssetView[] {
  const localMap = new Map<
    string,
    {
      assetId: string;
      fallbackName: string;
      isReusableOriginal: boolean;
      locations: DeckAssetLocation[];
      inferredSources: string[];
    }
  >();

  const ensureLocal = (assetId: string, fallbackName: string) => {
    let entry = localMap.get(assetId);
    if (!entry) {
      entry = { assetId, fallbackName, isReusableOriginal: false, locations: [], inferredSources: [] };
      localMap.set(assetId, entry);
    }
    return entry;
  };

  if (deck.logo?.assetId) {
    const entry = ensureLocal(deck.logo.assetId, '整稿品牌 Logo');
    entry.isReusableOriginal = true;
    entry.locations.push({
      kind: 'logo',
      slideId: deck.slides[0]?.id,
      slideNumber: deck.slides[0] ? 1 : undefined,
      slideTitle: deck.slides[0]?.name,
      objectName: '整稿品牌 Logo',
    });
  }

  deck.slides.forEach((slide, sIdx) => {
    const slideSources: string[] = [];
    for (const el of slide.elements) {
      if (el.hidden || el.type !== 'text') continue;
      const txt = el.text.trim().replace(/\s+/g, ' ');
      if (!txt) continue;
      if (el.geometry.y >= 625 || sourceHintRegex.test(txt)) {
        if (!slideSources.includes(txt)) slideSources.push(txt.slice(0, 240));
      }
    }
    for (const el of slide.elements) {
      if (el.hidden || el.type !== 'image' || !el.assetId) continue;
      const entry = ensureLocal(el.assetId, el.name || '文稿图片');
      const isFallback = Boolean(el.officeFallback);
      if (!isFallback) entry.isReusableOriginal = true;
      entry.locations.push({
        kind: 'slide',
        slideId: slide.id,
        slideNumber: sIdx + 1,
        slideTitle: slide.name,
        objectId: el.id,
        objectName: el.name,
        ...(isFallback ? { officeFallback: true } : {}),
      });
      for (const s of slideSources) {
        if (!entry.inferredSources.includes(s)) entry.inferredSources.push(s);
      }
    }
  });

  const merged: MergedDeckAssetView[] = [];
  const seen = new Set<string>();

  const toView = (
    assetId: string,
    name: string,
    isReusableOriginal: boolean,
    locations: DeckAssetLocation[],
    inferredSources: string[],
    prov: AssetProvenance | null,
    mime?: string,
    byteLength?: number,
  ): MergedDeckAssetView => {
    const originKind = prov?.kind ?? 'deck';
    const originLabel =
      originKind === 'wikimedia'
        ? 'Wikimedia 开放许可'
        : originKind === 'ai'
          ? 'AI 专属插图'
          : originKind === 'upload'
            ? '本地上传原图'
            : isReusableOriginal
              ? '文稿可复用原图'
              : 'Office 兼容预览';
    const attributionOrSource =
      prov?.attributionText?.trim() ||
      inferredSources[0] ||
      (locations.length ? '' : '已授权存入本稿素材库，可复制 assetId 供 Agent 排版引用');

    return {
      assetId,
      name,
      ...(mime ? { mime } : {}),
      ...(byteLength !== undefined ? { byteLength } : {}),
      isReusableOriginal,
      originKind,
      originLabel,
      locations,
      attributionOrSource,
      ...(prov?.usageBoundary ? { usageBoundary: prov.usageBoundary } : {}),
      ...(prov?.sourceUrl ? { sourceUrl: prov.sourceUrl } : {}),
      ...(prov?.license ? { license: prov.license } : {}),
      ...(prov?.licenseUrl ? { licenseUrl: prov.licenseUrl } : {}),
      ...(prov?.author ? { author: prov.author } : {}),
    };
  };

  for (const item of serverItems) {
    seen.add(item.assetId);
    const local = localMap.get(item.assetId);
    const locations = local?.locations.length ? local.locations : item.locations;
    const inferred = local?.inferredSources.length ? local.inferredSources : item.inferredSources;
    const reusable = local ? local.isReusableOriginal : item.isReusableOriginal;
    merged.push(
      toView(item.assetId, item.name, reusable, locations, inferred, item.provenance, item.mime, item.byteLength),
    );
  }

  for (const local of localMap.values()) {
    if (seen.has(local.assetId)) continue;
    merged.push(
      toView(local.assetId, local.fallbackName, local.isReusableOriginal, local.locations, local.inferredSources, null),
    );
  }

  // Prioritize genuine reusable originals over Office fallback previews
  return merged.sort((a, b) => Number(b.isReusableOriginal) - Number(a.isReusableOriginal));
}

export function formatAgentAssetPromptSnippet(item: Pick<MergedDeckAssetView, 'assetId' | 'name' | 'attributionOrSource' | 'originKind'>): string {
  const sourceNote = item.attributionOrSource ? `，出处说明：「${item.attributionOrSource}」` : '';
  const boundaryNote = item.originKind === 'ai' ? '（注意：此为 AI 概念示意插图，请勿描述为实拍或实验原图）' : '';
  return `请使用已授权图片 assetId: "${item.assetId}"（名称：${item.name}${sourceNote}）${boundaryNote}`;
}

export function stripCommonsHtml(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function isAllowedCommonsOpenLicense(licenseShortName: string, nonFreeValue?: string): boolean {
  if (nonFreeValue && /^(?:true|1|yes)$/i.test(nonFreeValue.trim())) return false;
  const norm = licenseShortName.trim();
  if (!norm) return false;
  if (/non-?free|fair\s*use|all\s*rights\s*reserved|no\s*derivatives|cc[\s-]*by[\s-]*(?:nc|nd)/i.test(norm)) {
    return false;
  }
  return /^(?:cc0|public\s*domain|pd\b|cc[\s-]*by(?:[\s-]*sa)?\b|gfdl\b|fal\b|free\s*art|attribution\b)/i.test(norm);
}

export function buildWikimediaSearchUrl(explicitKeyword: string, limit = 10): string {
  const keyword = explicitKeyword.trim().replace(/\s+/g, ' ');
  if (!keyword) {
    throw new Error('请输入明确的搜索关键词（不会自动发送当前文稿内容）');
  }
  if (keyword.length > 120) {
    throw new Error('搜索关键词请控制在 120 个字符以内');
  }
  const safeLimit = Math.max(1, Math.min(20, Math.floor(limit)));
  const url = new URL(WIKIMEDIA_COMMONS_API_URL);
  url.searchParams.set('action', 'query');
  url.searchParams.set('format', 'json');
  url.searchParams.set('origin', '*');
  url.searchParams.set('generator', 'search');
  url.searchParams.set('gsrnamespace', '6');
  url.searchParams.set('gsrlimit', String(safeLimit));
  url.searchParams.set('gsrsearch', `${keyword} filetype:bitmap`);
  url.searchParams.set('prop', 'imageinfo');
  url.searchParams.set('iiprop', 'url|mime|size|dimensions|extmetadata');
  url.searchParams.set('iiurlwidth', '1280');
  return url.toString();
}

function isAllowedUploadUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && parsed.hostname === WIKIMEDIA_UPLOAD_HOST;
  } catch {
    return false;
  }
}

function isAllowedDescriptionUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && parsed.hostname === WIKIMEDIA_WEB_HOST;
  } catch {
    return false;
  }
}

export function parseWikimediaSearchResponse(payload: unknown): WikimediaCommonsCandidate[] {
  const pagesObj = (payload as { query?: { pages?: Record<string, unknown> } })?.query?.pages;
  if (!pagesObj || typeof pagesObj !== 'object') return [];

  const results: WikimediaCommonsCandidate[] = [];
  for (const rawPage of Object.values(pagesObj)) {
    const page = rawPage as {
      pageid?: number;
      title?: string;
      imageinfo?: Array<{
        url?: string;
        thumburl?: string;
        descriptionurl?: string;
        mime?: string;
        size?: number;
        width?: number;
        height?: number;
        thumbwidth?: number;
        thumbheight?: number;
        extmetadata?: Record<string, { value?: string }>;
      }>;
    };
    const info = page.imageinfo?.[0];
    if (!page.pageid || !page.title || !info) continue;

    const rawMime = (info.mime ?? '').toLowerCase();
    // Accept native PNG/JPEG (or PNG/JPEG thumbnail generated by Commons for large bitmaps)
    const thumbIsJpegOrPng =
      isAllowedUploadUrl(info.thumburl) && /\.(?:png|jpe?g)$/i.test(new URL(info.thumburl).pathname);
    if (rawMime !== 'image/png' && rawMime !== 'image/jpeg' && !thumbIsJpegOrPng) continue;

    const ext = info.extmetadata ?? {};
    const licenseShort = stripCommonsHtml(ext.LicenseShortName?.value || ext.UsageTerms?.value);
    if (!isAllowedCommonsOpenLicense(licenseShort, ext.NonFree?.value)) continue;

    const originalFits =
      (rawMime === 'image/png' || rawMime === 'image/jpeg') &&
      isAllowedUploadUrl(info.url) &&
      typeof info.size === 'number' &&
      info.size > 0 &&
      info.size <= MAX_ASSET_IMAGE_BYTES &&
      typeof info.width === 'number' &&
      typeof info.height === 'number' &&
      info.width * info.height <= 40_000_000;

    const downloadUrl = originalFits
      ? info.url!
      : isAllowedUploadUrl(info.thumburl)
        ? info.thumburl
        : null;
    if (!downloadUrl) continue;

    const downloadPath = new URL(downloadUrl).pathname.toLowerCase();
    const resolvedMime: 'image/png' | 'image/jpeg' =
      rawMime === 'image/png' || downloadPath.endsWith('.png') ? 'image/png' : 'image/jpeg';

    const descriptionUrl = isAllowedDescriptionUrl(info.descriptionurl)
      ? info.descriptionurl
      : `https://${WIKIMEDIA_WEB_HOST}/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`;

    const displayTitle = page.title
      .replace(/^File:/i, '')
      .replace(/\.[a-zA-Z0-9]+$/, '')
      .replace(/_/g, ' ')
      .trim()
      .slice(0, 120) || 'Wikimedia 图片';

    const author =
      stripCommonsHtml(ext.Attribution?.value || ext.Artist?.value || ext.Credit?.value).slice(0, 120) ||
      'Wikimedia Commons 贡献者';
    const rawLicenseUrl = stripCommonsHtml(ext.LicenseUrl?.value);
    const licenseUrl = /^https:\/\//i.test(rawLicenseUrl) ? rawLicenseUrl : undefined;
    const isPublicDomain = /^(?:cc0|public\s*domain|pd\b)/i.test(licenseShort);
    const usageNotice = isPublicDomain
      ? '公有领域 / CC0 开放许可，建议保留来源出处以便核查'
      : `开放许可（${licenseShort}），使用时请保留作者署名与许可链接`;
    const attributionText = `来源：Wikimedia Commons《${displayTitle}》，作者：${author}，许可：${licenseShort}（${descriptionUrl}）`;

    results.push({
      pageId: page.pageid,
      title: page.title,
      displayTitle,
      author,
      licenseShortName: licenseShort,
      ...(licenseUrl ? { licenseUrl } : {}),
      usageNotice,
      descriptionUrl,
      thumbnailUrl: isAllowedUploadUrl(info.thumburl) ? info.thumburl : downloadUrl,
      downloadUrl,
      mime: resolvedMime,
      width: originalFits ? (info.width ?? 1280) : (info.thumbwidth ?? info.width ?? 1280),
      height: originalFits ? (info.height ?? 720) : (info.thumbheight ?? info.height ?? 720),
      attributionText,
    });
  }

  return results;
}

export async function searchWikimediaCommons(
  explicitKeyword: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<WikimediaCommonsCandidate[]> {
  const endpoint = buildWikimediaSearchUrl(explicitKeyword, 10);
  const response = await fetchImpl(endpoint, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Wikimedia Commons 检索暂时不可用（HTTP ${response.status}）`);
  }
  const body = await response.json();
  return parseWikimediaSearchResponse(body);
}

/**
 * Executed in the browser ONLY after the user explicitly clicks to select a specific Wikimedia result.
 * Verifies strict upload.wikimedia.org host, PNG/JPEG magic bytes, and <= 5 MB size before returning a File.
 */
export async function downloadWikimediaCommonsImageFile(
  candidate: WikimediaCommonsCandidate,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<File> {
  if (!isAllowedUploadUrl(candidate.downloadUrl)) {
    throw new Error('仅允许从固定的 upload.wikimedia.org 域名下载开放许可图片');
  }
  const response = await fetchImpl(candidate.downloadUrl, {
    method: 'GET',
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) {
    throw new Error(`下载所选 Wikimedia 图片失败（HTTP ${response.status}）`);
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_ASSET_IMAGE_BYTES) {
    throw new Error('所选图片超过 5 MB 上限或内容为空，请选择其他尺寸或图片');
  }
  const bytes = new Uint8Array(buffer);
  const isPng =
    bytes.length >= 8 &&
    bytes[0] === 137 &&
    bytes[1] === 80 &&
    bytes[2] === 78 &&
    bytes[3] === 71 &&
    bytes[4] === 13 &&
    bytes[5] === 10 &&
    bytes[6] === 26 &&
    bytes[7] === 10;
  const isJpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!isPng && !isJpeg) {
    throw new Error('所选 Wikimedia 资源不是有效的 PNG 或 JPEG 位图');
  }
  const mime = isPng ? 'image/png' : 'image/jpeg';
  const ext = isPng ? 'png' : 'jpg';
  const safeFileName = `${candidate.displayTitle.slice(0, 80)}.${ext}`;
  return new File([buffer], safeFileName, { type: mime });
}
