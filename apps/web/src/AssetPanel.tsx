import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Download, Eye, Link2, Plus, RefreshCw, ShieldAlert, Sparkles } from 'lucide-react';
import type { Deck } from '@suslide/document';
import type { AiImageCapability, AssetProvenance, DeckAssetCatalogItem } from '../../api/src/asset-library.ts';
import { api, assetImage } from './api.ts';
import { imageUpload } from './clipboard.ts';
import {
  downloadWikimediaCommonsImageFile,
  type MergedDeckAssetView,
  mergeDeckAssetsForPanel,
  searchWikimediaCommons,
  WIKIMEDIA_COMMONS_API_URL,
  type WikimediaCommonsCandidate,
} from './wikimediaCommons.ts';
import './AssetPanel.css';

export type LibraryAsset = {id: string; name: string; width: number; height: number};
export type LibraryAttachment = { file: File; sourceNote: string };

type Props = {
  onInsertAsset?: (asset: LibraryAsset) => Promise<boolean>;
  onAttachAsset?: (asset: LibraryAttachment) => void;
  onOpenDesignResources?: () => void;
  canInsert: boolean;
  deck: Deck;
  canEdit: boolean;
  onLocate: (slideId: string, objectIds: string[]) => void;
  notify: (text: string) => void;
};

type TabKey = 'deck' | 'wikimedia' | 'ai';

export function AssetPanel({ deck, canEdit, onLocate, notify, onAttachAsset, onInsertAsset, canInsert, onOpenDesignResources }: Props) {
  const [expanded, setExpanded] = useState(true);
  const [usingImage, setUsingImage] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function applyLibraryImage(item: MergedDeckAssetView, action: 'insert' | 'attach') {
    if (usingImage || !canEdit || !item.isReusableOriginal) return;
    setCatalogError('');
    setUsingImage(true);
    try {
      if (action === 'insert' && onInsertAsset && canInsert) {
        const image = await assetImage(item.assetId);
        if (mounted.current && await onInsertAsset({
          id: item.assetId, name: item.name, width: image.naturalWidth, height: image.naturalHeight,
        })) notify('图片已插入，可用撤销恢复。');
      } else if (action === 'attach' && onAttachAsset) {
        const response = await fetch('/api/assets/' + encodeURIComponent(item.assetId), {
          credentials: 'same-origin', redirect: 'error',
        });
        if (!response.ok) throw new Error('当前账号无法读取这张图片。');
        const blob = await response.blob();
        const file = new File([blob], item.name.slice(0, 190) || '图片', {type: blob.type});
        const sourceNote = [item.attributionOrSource, item.author, item.sourceUrl, item.license, item.licenseUrl,
          item.usageBoundary, item.originKind === 'ai' ? 'AI 生成示意图，非实拍' : '']
          .filter((part, index, all) => part && all.indexOf(part) === index).join(' · ');
        if (mounted.current) onAttachAsset({file, sourceNote});
      }
    } catch (e) {
      if (mounted.current) setCatalogError(e instanceof Error ? e.message : '图片加载失败，请重试。');
    } finally { if (mounted.current) setUsingImage(false); }
  }
  const [tab, setTab] = useState<TabKey>('deck');
  const [serverAssets, setServerAssets] = useState<DeckAssetCatalogItem[]>([]);
  const [aiCap, setAiCap] = useState<AiImageCapability | null>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [catalogError, setCatalogError] = useState('');

  // Local upload state (reusing existing imageUpload + POST /api/assets)
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadSourceNote, setUploadSourceNote] = useState('');
  const [uploadingLocal, setUploadingLocal] = useState(false);

  // Wikimedia Commons explicit search & import state
  const [commonsQuery, setCommonsQuery] = useState('');
  const [commonsSearching, setCommonsSearching] = useState(false);
  const [commonsSearched, setCommonsSearched] = useState(false);
  const [commonsError, setCommonsError] = useState('');
  const [commonsResults, setCommonsResults] = useState<WikimediaCommonsCandidate[]>([]);
  const [importingPageId, setImportingPageId] = useState<number | null>(null);

  // Optional AI exclusive illustration state (strictly gated by SUSLIDE_IMAGE_API_KEY + explicit confirmation)
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiSize, setAiSize] = useState<'1024x1024' | '1536x1024' | '1024x1536'>('1024x1024');
  const [aiConfirmOpen, setAiConfirmOpen] = useState(false);
  const [aiConfirmChecked, setAiConfirmChecked] = useState(false);
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiError, setAiError] = useState('');

  const loadCatalog = useCallback(async () => {
    setLoadingCatalog(true);
    setCatalogError('');
    try {
      const res = await api<{ assets: DeckAssetCatalogItem[]; aiIllustration: AiImageCapability }>(
        `/api/decks/${deck.id}/assets`,
      );
      setServerAssets(res.assets);
      setAiCap(res.aiIllustration);
    } catch (e) {
      setCatalogError(e instanceof Error ? e.message : '读取本稿素材目录失败');
    } finally {
      setLoadingCatalog(false);
    }
  }, [deck.id]);

  useEffect(() => {
    if (!expanded) return;
    void loadCatalog();
  }, [expanded, deck.revision, loadCatalog]);

  const mergedAssets = useMemo(
    () => mergeDeckAssetsForPanel(deck, serverAssets),
    [deck, serverAssets],
  );
  const reusableCount = useMemo(
    () => mergedAssets.filter(a => a.isReusableOriginal).length,
    [mergedAssets],
  );

  async function copyText(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify(message);
    } catch {
      notify('浏览器剪贴板不可用，请手动选中复制');
    }
  }

  async function handleLocalFileChange(file: File | undefined) {
    if (!file) return;
    if (!canEdit) {
      notify('当前为只读权限，无法上传图片素材');
      return;
    }
    setUploadingLocal(true);
    setCatalogError('');
    try {
      const payload = await imageUpload(file);
      const created = await api<{ id: string; name: string; mime: string }>('/api/assets', {
        method: 'POST',
        body: JSON.stringify({ ...payload, deckId: deck.id }),
      });
      const trimmedNote = uploadSourceNote.trim();
      const provenance: AssetProvenance = {
        kind: 'upload',
        title: created.name,
        ...(trimmedNote
          ? { attributionText: /^(?:来源|出处)[:：]/.test(trimmedNote) ? trimmedNote : `来源：${trimmedNote}` }
          : {}),
      };
      await api(`/api/decks/${deck.id}/assets/provenance`, {
        method: 'POST',
        body: JSON.stringify({ assetId: created.id, provenance }),
      });
      setUploadSourceNote('');
      await loadCatalog();
      notify(`图片已存入素材库，可直接插入或附到对话`);
    } catch (e) {
      setCatalogError(e instanceof Error ? e.message : '图片上传失败');
    } finally {
      setUploadingLocal(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleWikimediaSearch() {
    setCommonsError('');
    const keyword = commonsQuery.trim();
    if (!keyword) {
      setCommonsError('请手动输入检索关键词（系统绝不自动外发当前文稿文字）');
      return;
    }
    setCommonsSearching(true);
    setCommonsSearched(true);
    try {
      const list = await searchWikimediaCommons(keyword);
      setCommonsResults(list);
    } catch (e) {
      setCommonsError(e instanceof Error ? e.message : 'Wikimedia Commons 检索失败');
    } finally {
      setCommonsSearching(false);
    }
  }

  async function handleImportWikimediaCandidate(item: WikimediaCommonsCandidate) {
    if (!canEdit) {
      notify('当前为只读权限，无法导入外部素材');
      return;
    }
    setImportingPageId(item.pageId);
    setCommonsError('');
    try {
      // Browser downloads PNG/JPEG ONLY after explicit user selection, then feeds existing authorized upload pipeline
      const file = await downloadWikimediaCommonsImageFile(item);
      const payload = await imageUpload(file);
      const created = await api<{ id: string; name: string; mime: string }>('/api/assets', {
        method: 'POST',
        body: JSON.stringify({ ...payload, deckId: deck.id }),
      });
      const provenance: AssetProvenance = {
        kind: 'wikimedia',
        title: item.displayTitle,
        author: item.author,
        license: item.licenseShortName,
        ...(item.licenseUrl ? { licenseUrl: item.licenseUrl } : {}),
        sourceUrl: item.descriptionUrl,
        attributionText: item.attributionText,
        usageBoundary: item.usageNotice,
      };
      await api(`/api/decks/${deck.id}/assets/provenance`, {
        method: 'POST',
        body: JSON.stringify({ assetId: created.id, provenance }),
      });
      await loadCatalog();
      setTab('deck');
      notify(`图片已导入，请保留作者与许可出处`);
    } catch (e) {
      setCommonsError(e instanceof Error ? e.message : '下载或导入所选图片失败');
    } finally {
      setImportingPageId(null);
    }
  }

  async function handleConfirmAiGenerate() {
    if (!canEdit || !aiCap?.enabled || !aiConfirmChecked) return;
    setAiGenerating(true);
    setAiError('');
    try {
      await api<{ asset: { id: string; name: string } }>(`/api/decks/${deck.id}/assets/ai-generate`, {
        method: 'POST',
        body: JSON.stringify({
          prompt: aiPrompt.trim(),
          size: aiSize,
          confirmed: true,
        }),
      });
      setAiPrompt('');
      setAiConfirmChecked(false);
      setAiConfirmOpen(false);
      await loadCatalog();
      setTab('deck');
      notify(`已生成插图，使用时请保留 AI 生成说明`);
    } catch (e) {
      setAiError(e instanceof Error ? e.message : 'AI 插图生成失败');
    } finally {
      setAiGenerating(false);
    }
  }

  const aiEnabled = Boolean(canEdit && aiCap?.enabled);

  return (
    <>
    {onOpenDesignResources && <button type="button" data-testid="library-design-resources" className="asset-btn asset-design-entry" disabled={!canInsert} onClick={onOpenDesignResources}>
      <Plus size={14} /> 插入图标与科研图示
    </button>}
    <details
      open={expanded}
      className="asset-panel"
      data-testid="asset-panel"
      onToggle={e => setExpanded(e.currentTarget.open)}
    >
      <summary>
        <span>图片</span>
        <span className="asset-summary-badge">{reusableCount} 张可复用原图</span>
      </summary>
      {expanded && (
        <div className="asset-body">


          <div className="asset-tabs" role="tablist" aria-label="素材来源分类">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'deck'}
              className={tab === 'deck' ? 'active' : ''}
              onClick={() => setTab('deck')}
            >
              本稿 ({mergedAssets.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'wikimedia'}
              className={tab === 'wikimedia' ? 'active' : ''}
              onClick={() => setTab('wikimedia')}
            >
              开放图库
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'ai'}
              className={tab === 'ai' ? 'active' : ''}
              onClick={() => setTab('ai')}
            >
              AI 插图
            </button>
          </div>

          {tab === 'deck' && (
            <div>
              <div className="asset-upload-box">
                <div className="asset-row" style={{ marginTop: 0 }}>
                  <input
                    type="text"
                    className="asset-input"
                    placeholder="可选：标注上传图片的真实来源/拍摄说明"
                    maxLength={200}
                    value={uploadSourceNote}
                    disabled={!canEdit || uploadingLocal}
                    onChange={e => setUploadSourceNote(e.target.value)}
                  />
                </div>
                <div className="asset-row" style={{ marginBottom: 0 }}>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg"
                    hidden
                    disabled={!canEdit || uploadingLocal}
                    onChange={e => void handleLocalFileChange(e.target.files?.[0])}
                  />
                  <button
                    type="button"
                    className="asset-btn primary"
                    disabled={!canEdit || uploadingLocal}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Plus size={12} /> {uploadingLocal ? '上传中…' : '上传本地 PNG/JPEG（≤5MB）'}
                  </button>
                  <button
                    type="button"
                    className="asset-btn"
                    disabled={loadingCatalog}
                    onClick={() => void loadCatalog()}
                    title="刷新本稿受权素材目录"
                  >
                    <RefreshCw size={12} /> 刷新
                  </button>
                </div>
                {!canEdit && <p className="asset-error">当前为只读权限，可查看与定位已有素材，不能上传新素材。</p>}
              </div>

              {catalogError && <p className="asset-error" role="alert">{catalogError}</p>}

              {!mergedAssets.length ? (
                <div className="asset-boundary">
                  可上传 PNG 或 JPEG，也可从开放图库选图。
                </div>
              ) : (
                <div className="asset-list">
                  {mergedAssets.map(item => (
                    <article className="asset-card" key={item.assetId} data-asset-id={item.assetId}>
                      <div className="asset-card-head">
                        <img
                          className="asset-thumb"
                          src={`/api/assets/${encodeURIComponent(item.assetId)}`}
                          alt={item.name}
                          loading="lazy"
                        />
                        <div className="asset-card-meta">
                          <strong>{item.name}</strong>
                          <span
                            className={`asset-tag ${item.originKind === 'ai' ? 'ai' : item.originKind === 'wikimedia' ? 'wikimedia' : ''}`}
                          >
                            {item.originLabel}
                          </span>

                        </div>
                      </div>

                      {item.attributionOrSource && (
                        <div className="asset-source-text">{item.attributionOrSource}</div>
                      )}
                      {item.usageBoundary && (
                        <p style={{ fontSize: 11, color: '#6b5b7b', margin: '4px 0' }}>边界提示：{item.usageBoundary}</p>
                      )}
                      {item.sourceUrl && (
                        <a className="asset-ext-link" href={item.sourceUrl} target="_blank" rel="noopener noreferrer">
                          查看 Wikimedia 原始许可页 <Link2 size={11} />
                        </a>
                      )}

                      {item.locations.length > 0 && (
                        <div className="asset-locations">
                          {item.locations.map((loc, idx) => (
                            <button
                              key={`${loc.slideId ?? 'logo'}_${loc.objectId ?? idx}`}
                              type="button"
                              className="asset-loc-btn"
                              disabled={!loc.slideId}
                              onClick={() => loc.slideId && onLocate(loc.slideId, loc.objectId ? [loc.objectId] : [])}
                              title="在画布中定位该图片所在页面与对象"
                            >
                              <Eye size={11} />{' '}
                              {loc.kind === 'logo'
                                ? '整稿 Logo'
                                : `第 ${loc.slideNumber} 页 · ${loc.objectName}${loc.officeFallback ? '（预览）' : ''}`}
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="asset-actions">
                        {item.isReusableOriginal && onInsertAsset && (
                          <button type="button" data-testid="asset-insert-slide" className="asset-btn primary"
                            disabled={!canInsert || usingImage} onClick={() => void applyLibraryImage(item, 'insert')}>
                            <Plus size={12} /> 插入当前页
                          </button>
                        )}
                        {item.isReusableOriginal && onAttachAsset && (
                          <button type="button" data-testid="asset-attach-chat" className="asset-btn"
                            disabled={!canEdit || usingImage} onClick={() => void applyLibraryImage(item, 'attach')}>
                            <Sparkles size={12} /> 附到对话
                          </button>
                        )}
                        {item.attributionOrSource && (
                          <button
                            type="button"
                            className="asset-btn"
                            onClick={() => void copyText(item.attributionOrSource, '已复制规范出处文字')}
                          >
                            <Copy size={11} /> 复制出处
                          </button>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'wikimedia' && (
            <div>
              <div className="asset-boundary">
                <strong>开放许可检索与隐私边界：</strong>仅在您显式输入关键词并点击“搜索”后，浏览器才向固定地址{' '}
                <code>{WIKIMEDIA_COMMONS_API_URL}</code> 检索 CC0 / Public Domain / CC BY / CC BY-SA 位图，<strong>绝不自动外发当前文稿标题或正文</strong>。明确点击“选用并导入”后才在浏览器下载 PNG/JPEG 转入本稿受权素材库。
              </div>

              <div className="asset-row">
                <input
                  type="search"
                  className="asset-input"
                  aria-label="Wikimedia Commons 搜索关键词"
                  placeholder="显式输入英文或中文关键词，如 solid state battery"
                  maxLength={120}
                  value={commonsQuery}
                  disabled={commonsSearching || importingPageId !== null}
                  onChange={e => setCommonsQuery(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleWikimediaSearch();
                    }
                  }}
                />
                <button
                  type="button"
                  className="asset-btn primary"
                  disabled={commonsSearching || !commonsQuery.trim() || importingPageId !== null}
                  onClick={() => void handleWikimediaSearch()}
                >
                  <Sparkles size={12} /> {commonsSearching ? '检索中…' : '搜索'}
                </button>
              </div>

              {commonsError && <p className="asset-error" role="alert">{commonsError}</p>}

              {commonsSearched && !commonsSearching && !commonsResults.length && !commonsError && (
                <p style={{ color: '#68788f', fontSize: 11 }}>未找到符合开放许可且 ≤5MB 的 PNG/JPEG 图片，请尝试更通用的英文学术/场景关键词。</p>
              )}

              {commonsResults.length > 0 && (
                <div className="asset-list">
                  {commonsResults.map(item => (
                    <article className="asset-card" key={item.pageId}>
                      <div className="asset-card-head">
                        <img className="asset-thumb" src={item.thumbnailUrl} alt={item.displayTitle} loading="lazy" />
                        <div className="asset-card-meta">
                          <strong>{item.displayTitle}</strong>
                          <span className="asset-tag wikimedia">{item.licenseShortName}</span>
                          <span style={{ display: 'block', fontSize: 11, color: '#58697e', marginTop: 2 }}>
                            作者：{item.author} · {item.width}×{item.height}
                          </span>
                        </div>
                      </div>

                      <p style={{ fontSize: 11, color: '#4a5d73', margin: '5px 0' }}>{item.usageNotice}</p>
                      <div className="asset-source-text">{item.attributionText}</div>

                      <div className="asset-actions">
                        <a
                          className="asset-ext-link"
                          href={item.descriptionUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          原页与许可详情 <Link2 size={11} />
                        </a>
                        {item.licenseUrl && (
                          <a
                            className="asset-ext-link"
                            href={item.licenseUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            许可文本 <Link2 size={11} />
                          </a>
                        )}
                      </div>

                      <div className="asset-actions">
                        <button
                          type="button"
                          className="asset-btn primary"
                          disabled={!canEdit || importingPageId !== null}
                          onClick={() => void handleImportWikimediaCandidate(item)}
                        >
                          <Download size={12} />{' '}
                          {importingPageId === item.pageId ? '正在下载并转入受权库…' : '选用并导入本稿'}
                        </button>
                        <button
                          type="button"
                          className="asset-btn"
                          onClick={() => void copyText(item.attributionText, '已复制 Wikimedia 规范署名出处')}
                        >
                          <Copy size={11} /> 复制出处文字
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'ai' && (
            <div>
              {!aiEnabled ? (
                <div className="asset-boundary disabled" role="status" data-testid="ai-image-disabled-notice">
                  <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                    <ShieldAlert size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                    <div>
                      <strong>AI 专属插图当前不可用</strong>
                      <p style={{ margin: '4px 0 0' }}>
                        {aiCap && !aiCap.enabled
                          ? aiCap.reason
                          : !canEdit
                            ? '当前账号对本篇文稿无编辑授权，不可启用 AI 插图生成。'
                            : '仅限本机所有者账号（local-editor）在本机管理员显式配置独立环境变量 SUSLIDE_IMAGE_API_KEY 后启用（其他注册账号不可共用本机计费额度，系统严禁套用 Codex 或其他凭证，前端不接触任何密钥）。'}
                      </p>
                    </div>
                  </div>
                </div>
              ) : (
                <div>
                  <div className="asset-boundary">
                    <strong>AI 专属插图边界：</strong>仅限本机所有者账号使用服务端独立配置的 <code>SUSLIDE_IMAGE_API_KEY</code> 调用固定接口{' '}
                    <code>{aiCap?.endpoint}</code> 单次仅生成 <strong>1 张</strong> 图像并直接存入本稿受权素材库（其他注册账号不可共用本机图片计费额度）。前端不读取密钥，绝不自动外发文稿；生成图像须标注 AI 来源，<strong>禁止充当真实实验观测、新闻摄影或权威统计图表</strong>。
                  </div>

                  <textarea
                    className="asset-textarea"
                    rows={3}
                    maxLength={1000}
                    aria-label="AI 插图提示词"
                    placeholder="显式输入单张概念插图描述（仅发送此框内文字，不附带文稿内容）"
                    value={aiPrompt}
                    disabled={aiGenerating}
                    onChange={e => {
                      setAiPrompt(e.target.value);
                      setAiConfirmOpen(false);
                      setAiConfirmChecked(false);
                    }}
                  />

                  <div className="asset-row">
                    <select
                      className="asset-select"
                      aria-label="插图画幅尺寸"
                      value={aiSize}
                      disabled={aiGenerating}
                      onChange={e => setAiSize(e.target.value as typeof aiSize)}
                    >
                      <option value="1024x1024">方形 1024×1024</option>
                      <option value="1536x1024">横幅 1536×1024</option>
                      <option value="1024x1536">竖幅 1024×1536</option>
                    </select>
                    <button
                      type="button"
                      className="asset-btn primary"
                      style={{ whiteSpace: 'nowrap' }}
                      disabled={aiGenerating || aiPrompt.trim().length < 4}
                      onClick={() => setAiConfirmOpen(true)}
                    >
                      <Sparkles size={12} /> 准备生成单张
                    </button>
                  </div>

                  {aiConfirmOpen && (
                    <div className="asset-confirm-box" role="region" aria-label="AI 插图外发与边界确认">
                      <strong>请本人确认外发范围与使用边界：</strong>
                      <p>
                        即将仅把您输入的提示词（共 {aiPrompt.trim().length} 字）发送至固定地址{' '}
                        <code>{aiCap?.endpoint}</code> 生成 1 张 PNG/JPEG 图片并存入本地受权素材库。
                      </p>
                      <label>
                        <input
                          type="checkbox"
                          checked={aiConfirmChecked}
                          disabled={aiGenerating}
                          onChange={e => setAiConfirmChecked(e.target.checked)}
                        />
                        <span>我本人确认发起本次单张生成，并知悉 AI 生成插图须标明来源、不作为真实事实或实验证据使用。</span>
                      </label>
                      <div className="asset-actions">
                        <button
                          type="button"
                          className="asset-btn primary"
                          disabled={!aiConfirmChecked || aiGenerating}
                          onClick={() => void handleConfirmAiGenerate()}
                        >
                          {aiGenerating ? '正在生成单张插图…' : '确认生成并存入本稿'}
                        </button>
                        <button
                          type="button"
                          className="asset-btn"
                          disabled={aiGenerating}
                          onClick={() => {
                            setAiConfirmOpen(false);
                            setAiConfirmChecked(false);
                          }}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}

                  {aiError && <p className="asset-error" role="alert">{aiError}</p>}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </details>
    </>
  );
}
