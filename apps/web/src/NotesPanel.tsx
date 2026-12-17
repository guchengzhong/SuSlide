import { mergeDraftChanges } from './localDrafts.ts';
import { useEffect, useRef, useState } from 'react';
import { Copy, FileText, Save, X } from 'lucide-react';
import type { Deck, Slide } from '@suslide/document';
import { uid } from './useWorkspace.ts';
type Draft = { key: string; text: string; version: number };
type Props = { deck: Deck; slideId: string; userId: string; readOnly: boolean; preview?: Slide; onSave: (slideId: string, notes: string, version: number, key: string) => Promise<boolean>; onDiscard: (key: string) => void; onClose: () => void; notify: (text: string) => void };
function read(key: string): Record<string, Draft> { try { const v = JSON.parse(localStorage.getItem(key) ?? '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([,d]:[string,any]) => d && typeof d.text === 'string' && typeof d.key === 'string' && Number.isInteger(d.version) && d.version > 0)) as Record<string,Draft> : {}; } catch { return {}; } }
export function NotesPanel({ deck, slideId, userId, readOnly, preview, onSave, onDiscard, onClose, notify }: Props) {
  const storageKey = `mappt.notes.v1.${userId}.${deck.id}`;
  const [drafts, setDrafts] = useState<Record<string,Draft>>(() => read(storageKey)), [busy, setBusy] = useState(false);
  const draftRef = useRef(drafts), busyRef = useRef(false); draftRef.current = drafts;
  const page = deck.slides.find(s => s.id === slideId), draft = drafts[slideId], conflict = Boolean(draft && page && draft.version !== (page.fieldVersions.notes ?? 1));
  function persist(next: Record<string, Draft>) {
    const previous = draftRef.current;
    draftRef.current = next;
    setDrafts(next);
    try {
      const stored = mergeDraftChanges(read(storageKey), previous, next);
      localStorage.setItem(storageKey, JSON.stringify(stored));
    } catch { notify('备注候选暂时无法保存在浏览器，请复制所需文字。'); }
  }
  function remove(id: string) { const next = { ...draftRef.current }; if (next[id]) onDiscard(next[id].key); delete next[id]; persist(next); }
  useEffect(() => { const saved = Object.entries(draftRef.current).filter(([id,d]) => { const s = deck.slides.find(s => s.id === id); return s && (s.notes ?? '') === d.text && (s.fieldVersions.notes ?? 1) > d.version; }); if (saved.length) { const next = { ...draftRef.current }; for (const [id] of saved) delete next[id]; persist(next); } }, [deck]);
  function write(text: string) { if (!page || readOnly || preview) return; const old = draftRef.current[slideId]; if (!old && text === (page.notes ?? '')) return; if (old) onDiscard(old.key); persist({ ...draftRef.current, [slideId]: { key: uid('notes'), text, version: old?.version ?? page.fieldVersions.notes ?? 1 } }); }
  async function save() { const d = draftRef.current[slideId]; if (!d || readOnly || preview || !page || busyRef.current) return; busyRef.current = true; setBusy(true); try { if (await onSave(slideId,d.text,d.version,d.key) && draftRef.current[slideId]?.key === d.key) remove(slideId); } finally { busyRef.current = false; setBusy(false); } }
  async function copy(text: string) { try { await navigator.clipboard.writeText(text); notify('已复制备注候选'); } catch { notify('请选中备注候选后复制'); } }
  const orphans = Object.entries(drafts).filter(([id]) => !deck.slides.some(s => s.id === id));
  return <section className="notes-panel" aria-label="演讲者备注面板" onKeyDown={e => { e.stopPropagation(); if (e.nativeEvent.isComposing) return; if ((e.ctrlKey || e.metaKey) && ['Enter','s'].includes(e.key)) { e.preventDefault(); void save(); } }}>
    <header><span><FileText size={14}/>演讲者备注{preview ? ' · 草稿预览' : draft ? ' · 候选未保存' : ' · 已保存'}</span><div>{draft && !preview && <><button onClick={() => void copy(draft.text)}><Copy size={12}/>复制候选</button><button disabled={busy} onClick={() => remove(slideId)}>放弃候选</button><button disabled={readOnly || busy || !page} onClick={() => void save()}><Save size={12}/>{busy ? '保存中…' : '保存备注'}</button></>}<button aria-label="关闭备注面板" onClick={onClose}><X size={14}/></button></div></header>
    <textarea aria-label="页面演讲者备注" rows={4} maxLength={20000} placeholder="添加讲稿、提醒或补充说明。Ctrl＋Enter 保存。" readOnly={readOnly || Boolean(preview) || !page} disabled={busy} value={preview ? preview.notes ?? '' : draft?.text ?? page?.notes ?? ''} onChange={e => write(e.target.value)}/>
    {conflict && !preview && <div className="notes-conflict" role="alert">备注已有新版本，候选仍保留。复制候选或放弃后重新编辑。<details><summary>查看当前已保存备注</summary><pre>{page?.notes || '（空备注）'}</pre></details></div>}
    {orphans.map(([id,d]) => <div className="notes-orphan" key={id}><span>原页面已删除，备注候选仍保留。</span><button onClick={() => void copy(d.text)}>复制候选</button><button disabled={busy} onClick={() => remove(id)}>放弃候选</button><pre>{d.text}</pre></div>)}
  </section>;
}
