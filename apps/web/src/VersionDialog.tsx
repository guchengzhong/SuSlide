import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Download, History, LoaderCircle, X } from 'lucide-react';
import { compareDecks, versionFieldLabels, type Deck, type Slide } from '@suslide/document';
import type { VersionSummary } from '../../api/src/store.ts';
import { api } from './api.ts';
import { SlideCanvas } from './Canvas.tsx';
import { IconButton } from './ui.tsx';
import { mergeVersionList, mergedVersionRanges, readSignal, useVersionDetails, type VersionPage as VersionListPage } from './versionHistory.ts';
import { uid } from './useWorkspace.ts';

function VersionPage({ deck, slide, label, targetIds }: { deck: Deck; slide?: Slide; label: string; targetIds: string[] }) {
  const frame = useRef<HTMLDivElement>(null), [width, setWidth] = useState(320);
  useEffect(() => { const observer = new ResizeObserver(([entry]) => setWidth(Math.max(120, Math.floor(entry.contentRect.width)))); if (frame.current) observer.observe(frame.current); return () => observer.disconnect(); }, []);
  return <section className="version-preview" aria-label={label}><div className="version-preview-heading"><strong>{label}</strong><span>{slide?.name ?? '此版本中没有这一页'}</span></div><div ref={frame} className="version-preview-paper">{slide ? <SlideCanvas deck={deck} slide={slide} width={width} agentTargetIds={targetIds} /> : <div className="version-page-absent">此版本中没有这一页</div>}</div>{slide && <details className="version-notes"><summary>演讲者备注</summary><pre>{slide.notes || '（空备注）'}</pre></details>}</section>;
}
const statusLabels = { added: '新增', removed: '已删除', changed: '已修改', moved: '顺序变化', unchanged: '内容一致' };
const kindLabels = { created: '新建', edit: '修改', undo: '撤销/重做', baseline: '已有文稿', fork: '恢复副本' };
type VersionDialogProps = { deck: Deck; expectedUserId: string; canRestore: boolean; initialSlideId?: string; initialVersionId?: string; pendingCount: number; onClose: () => void; onForked: (deck: Deck) => Promise<void> };
export function VersionDialog(props: VersionDialogProps) {
  return <VersionHistory key={JSON.stringify([props.deck.id, props.expectedUserId])} {...props} />;
}
function VersionHistory({ deck, expectedUserId, canRestore, initialSlideId, initialVersionId, pendingCount, onClose, onForked }: VersionDialogProps) {
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [ranges, setRanges] = useState<ReturnType<typeof mergedVersionRanges>>([]);
  const cursor = ranges[0]?.before;
  const [headLoading, setHeadLoading] = useState(true), [olderLoading, setOlderLoading] = useState(false);
  const listLoading = headLoading || olderLoading;
  const [selectedId, setSelectedId] = useState<string | null>(initialVersionId ?? null), [targetId, setTargetId] = useState('current');
  const [pageId, setPageId] = useState(initialSlideId ?? ''), [objectId, setObjectId] = useState<string | null>(null), [title, setTitle] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState<'copy' | 'export' | 'exportPdf' | null>(null);
  const [headError, setHeadError] = useState(''), [olderError, setOlderError] = useState(''), [headRetry, setHeadRetry] = useState(0);
  const dialog = useRef<HTMLDivElement>(null), busyRef = useRef(false), forkRequest = useRef<{ versionId: string; title: string; key: string } | null>(null);
  const olderRead = useRef<AbortController | null>(null);
  const { snapshot, targetVersion, error: detailError, retry: retryDetails } = useVersionDetails(deck, versions, selectedId, targetId === 'current' ? null : targetId, headLoading && !versions.length);
  const readError = detailError || headError || olderError;
  const other = targetId === 'current' ? deck : targetVersion?.deck;
  const comparison = useMemo(() => snapshot && other ? compareDecks(snapshot.deck, other) : null, [snapshot, other]);
  const page = comparison?.slides.find(s => s.id === pageId) ?? comparison?.slides[0];
  useEffect(() => { dialog.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    setHeadLoading(true); setHeadError('');
    void api<VersionListPage>(`/api/decks/${deck.id}/versions`, { signal: readSignal(controller) }).then(result => {
      if (controller.signal.aborted) return;
      setVersions(old => mergeVersionList(old, result.versions));
      setRanges(old => mergedVersionRanges(old, result));
      setSelectedId(id => id ?? result.versions[0]?.id ?? null);
    }).catch(e => { if (!controller.signal.aborted) setHeadError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setHeadLoading(false); });
    return () => controller.abort();
  }, [deck.id, deck.revision, headRetry]);
  useEffect(() => () => olderRead.current?.abort(), []);
  useEffect(() => { setObjectId(null); setError(''); }, [selectedId, targetId]);
  useEffect(() => {
    if (!snapshot) return;
    setTitle(`${snapshot.title.slice(0, 140)} · 恢复副本`);
    const { deck: _deck, ...summary } = snapshot;
    setVersions(old => old.some(v => v.id === summary.id) ? old : mergeVersionList(old, [summary]));
  }, [snapshot]);
  async function earlier() {
    if (!cursor || olderRead.current) return;
    const controller = new AbortController();
    olderRead.current = controller; setOlderLoading(true); setOlderError('');
    try {
      const result = await api<VersionListPage>(`/api/decks/${deck.id}/versions?beforeRevision=${cursor}`, { signal: readSignal(controller) });
      if (controller.signal.aborted) return;
      setVersions(old => mergeVersionList(old, result.versions));
      setRanges(old => mergedVersionRanges(old, result, cursor));
    } catch (e) { if (!controller.signal.aborted) setOlderError(e instanceof Error ? e.message : '读取失败'); }
    finally { if (!controller.signal.aborted) { olderRead.current = null; setOlderLoading(false); } }
  }
  function retryReads() {
    if (headError) setHeadRetry(n => n + 1);
    if (olderError) void earlier();
    if (detailError) retryDetails();
  }
  async function restore() {
    if (!snapshot || !canRestore || busyRef.current || !title.trim()) return; busyRef.current = true; setBusy('copy'); setError('');
    const value = title.trim(); if (forkRequest.current?.versionId !== snapshot.id || forkRequest.current.title !== value) forkRequest.current = { versionId: snapshot.id, title: value, key: uid('version_copy') };
    try { const result = await api<{ deck: Deck }>(`/api/decks/${deck.id}/versions/${snapshot.id}/fork`, { method: 'POST', headers: { 'X-Mappt-User': expectedUserId }, body: JSON.stringify({ title: value, idempotencyKey: forkRequest.current.key }) }); await onForked(result.deck); }
    catch (e) { setError(e instanceof Error ? e.message : '恢复失败，可重试'); }
    finally { busyRef.current = false; setBusy(null); dialog.current?.focus(); }
  }
  async function download(format:'pptx'|'pdf'='pptx') {
    if (!snapshot || busyRef.current) return; busyRef.current = true; setBusy(format==='pptx'?'export':'exportPdf'); setError('');
    try {
      const response = await fetch(`/api/decks/${deck.id}/export.${format}?versionId=${snapshot.id}`, { credentials: 'same-origin', signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error((await response.json()).message);
      const url = URL.createObjectURL(await response.blob()), link = document.createElement('a'); link.href = url; link.download = `${snapshot.title} · 版本 ${snapshot.revision}.${format}`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { setError(e instanceof Error ? e.message : '导出失败'); }
    finally { busyRef.current = false; setBusy(null); dialog.current?.focus(); }
  }
  return <div className="image-crop-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busyRef.current) onClose(); }}><div ref={dialog} role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby="versions-title" className="image-crop-dialog versions-dialog" onMouseDown={e => { if (!(e.target as HTMLElement).closest('button,input,select,textarea,a')) dialog.current?.focus(); }} onKeyDown={event => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) {
      // Enter in the copy-name field would otherwise submit the restore form.
      if (event.key === 'Enter') event.preventDefault();
      return;
    }
    if (event.key === 'Escape' && !busyRef.current) { event.preventDefault(); onClose(); }
    if (event.key === 'Tab') { const fields = Array.from(dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled)')), i = fields.indexOf(document.activeElement as HTMLElement); if (event.shiftKey && i <= 0 || !event.shiftKey && i === fields.length - 1) { event.preventDefault(); fields[event.shiftKey ? fields.length - 1 : 0]?.focus(); } }
  }}>
    <header className="image-crop-header"><span><History size={18} /><strong id="versions-title">版本记录</strong><small>已保存的正式版本</small></span><IconButton label="关闭版本记录" disabled={Boolean(busy)} onClick={onClose}><X size={18} /></IconButton></header>
    {pendingCount > 0 && <div className="notice">有 {pendingCount} 条修改尚未保存，列表只包含已保存内容。</div>}
    <div className="versions-body"><aside className="versions-list" aria-label="历史版本列表">{versions.map(v => <button type="button" key={v.id} className={v.id === selectedId ? 'selected' : ''} aria-label={`查看版本 ${v.revision}`} aria-pressed={v.id === selectedId} disabled={Boolean(busy)} onClick={() => setSelectedId(v.id)}><div><strong>版本 {v.revision}</strong><span>{kindLabels[v.kind]}</span>{v.revision === deck.revision && <b>当前</b>}</div><p>{v.summary}</p><small>{v.sourceActor?.role === 'agent' ? `${v.sourceActor.name} · ${v.actor.name}批准` : v.actor.name} · {new Date(v.createdAt).toLocaleString('zh-CN')}</small><small>{v.slideCount} 页 · {v.objectCount} 个对象</small>{v.source && <small>恢复自 {v.source.title} · 版本 {v.source.revision}</small>}</button>)}{listLoading && <p className="version-loading"><LoaderCircle size={16} className="spin" />读取版本中…</p>}{cursor && <button className="versions-earlier" disabled={listLoading || Boolean(busy)} onClick={() => void earlier()}>加载更早版本</button>}</aside>
      <main className="versions-main"><div className="version-compare-controls"><label>对照<select aria-label="版本对照目标" disabled={Boolean(busy)} value={targetId} onChange={e => setTargetId(e.target.value)}><option value="current">当前文稿 · 版本 {deck.revision}</option>{versions.map(v => <option key={v.id} value={v.id}>历史版本 {v.revision}</option>)}</select></label><label>页面<select aria-label="版本比较页面" value={page?.id ?? ''} disabled={!comparison || Boolean(busy)} onChange={e => { setPageId(e.target.value); setObjectId(null); }}>{comparison?.slides.map(s => <option key={s.id} value={s.id}>{s.name} · {statusLabels[s.status]}</option>)}</select></label><button type="button" disabled={!snapshot || Boolean(busy)} onClick={() => void download()}><Download size={14} />{busy === 'export' ? '正在导出…' : '导出该版本'}</button><button type="button" disabled={!snapshot || Boolean(busy)} onClick={() => void download('pdf')}><Download size={14}/>{busy === 'exportPdf' ? '正在导出 PDF…' : '导出 PDF'}</button></div>
        {snapshot && other ? <><div className="version-comparison-summary" role="status">{comparison?.changedSlides || comparison?.fields.length ? <><strong>{comparison.changedSlides} 页有变化</strong><span>新增 {comparison.addedObjects} · 删除 {comparison.removedObjects} · 修改 {comparison.changedObjects} 个对象</span>{comparison.fields.length > 0 && <span>{comparison.fields.map(f => versionFieldLabels[f]).join('、')}</span>}</> : <span>两个版本的内容一致</span>}</div>
        {comparison?.fields.includes('title') && <p className="version-name-change"><span>文稿名称</span><span>{snapshot.deck.title}</span><span>→</span><strong>{other.title}</strong></p>}
        <div className="version-previews"><VersionPage deck={snapshot.deck} slide={snapshot.deck.slides.find(s => s.id === page?.id)} label={`历史版本 ${snapshot.revision}`} targetIds={objectId ? [objectId] : []} /><VersionPage deck={other} slide={other.slides.find(s => s.id === page?.id)} label={targetId === 'current' ? `当前版本 ${other.revision}` : `对照版本 ${other.revision}`} targetIds={objectId ? [objectId] : []} /></div>
        <div className="version-changes" aria-label="页面变化"><div className="section-title">{page?.name ?? '页面变化'}{page && <small>{statusLabels[page.status]}</small>}</div>{page?.fields.length ? <p className="rich-text-help">{page.fields.map(f => versionFieldLabels[f]).join('、')}有变化</p> : null}{page?.objects.map(change => <button type="button" key={change.id} disabled={Boolean(busy)} aria-pressed={objectId === change.id} onClick={() => setObjectId(id => id === change.id ? null : change.id)}><span className={`version-change-tag ${change.status}`}>{statusLabels[change.status]}</span><strong>{change.name}</strong><span>{change.fields.map(f => versionFieldLabels[f]).join('、')}</span></button>)}{page && !page.objects.length && <p className="muted">这一页没有对象内容变化。</p>}</div></> : <div className="version-loading"><LoaderCircle size={20} className="spin" />读取版本内容中…</div>}
      </main></div>
    {(error || readError) && <div className="image-crop-error" role="alert">{error || readError}{readError && <button type="button" className="text-action" onClick={retryReads}>重新读取版本</button>}</div>}
    <form className="image-crop-footer version-restore" onSubmit={e => { e.preventDefault(); void restore(); }}><label>副本名称<input aria-label="恢复副本文稿名称" maxLength={150} required value={title} disabled={!snapshot || Boolean(busy)} onChange={e => setTitle(e.target.value)} /></label><span>按历史版本 {snapshot?.revision ?? '—'} 新建文稿，可继续编辑。</span><button type="submit" className="primary-button" disabled={!snapshot || !canRestore || Boolean(busy) || !title.trim()}><Copy size={14} />{busy === 'copy' ? '正在恢复…' : '恢复为副本'}</button></form>
  </div></div>;
}
