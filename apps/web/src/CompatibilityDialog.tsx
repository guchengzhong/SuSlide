import { useEffect, useRef, useState } from 'react';
import { CircleCheck, TriangleAlert, X } from 'lucide-react';
import type { Deck } from '@suslide/document';
import { api } from './api.ts';
import './CompatibilityDialog.css';

type Risk = { message: string; slideId?: string; objectId?: string };
type ExportCheck = {
  revision: number;
  preserving: boolean;
  issues: Risk[];
  missingPreviews: Risk[];
  importWarnings: string[];
};

type Props = {
  deck: Deck;
  onClose: () => void;
  onLocate: (slideId: string, ids: string[]) => void;
  onExport: () => void;
};

export function CompatibilityDialog({ deck, onClose, onLocate, onExport }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [report, setReport] = useState<ExportCheck>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setReport(undefined);
    api<ExportCheck>(`/api/decks/${deck.id}/export-check`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setReport(data); })
      .catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '检查失败'); });
    return () => controller.abort();
  }, [deck.id, reload]);
  const changed = report && report.revision !== deck.revision;
  function issueRow(issue: Risk, index: number) {
    const position = deck.slides.findIndex(s => s.id === issue.slideId);
    const slide = deck.slides[position];
    const obj = slide?.elements.find(e => e.id === issue.objectId);
    return <li key={index}>
      {slide && <button type="button" onClick={() => { onClose(); onLocate(slide.id, obj ? [obj.id] : []); }}>
        第 {position + 1} 页{obj ? ' · ' + obj.name : ''} ↗
      </button>}
      <div>{issue.message}</div>
    </li>;
  }
  return <dialog ref={dialog} className="compatibility-dialog" aria-label="PPTX 兼容性检查"
    onCancel={e => { e.preventDefault(); onClose(); }}>
    <header><strong>PPTX 兼容性检查</strong>
      <button type="button" aria-label="关闭兼容性检查" onClick={onClose}><X size={17}/></button>
    </header>
    <div className="compatibility-report">
      {error || changed ? <p role="alert">{error || '文稿已更新，请重新检查当前版本。'}</p>
        : !report ? <p role="status">正在检查正式稿…</p> : <>
          <div className="compatibility-status" data-warning={!!report.issues.length}>
            {report.issues.length ? <TriangleAlert size={19}/> : <CircleCheck size={19}/>}
            <strong>{report.issues.length ? `${report.issues.length} 处修改可能影响保真导出`
              : report.preserving ? '当前修改未发现已知保真冲突' : '当前文稿使用标准 PPTX 导出'}</strong>
          </div>
          <p>正式稿 v{report.revision} · {deck.slides.length} 页。{report.issues.length
            ? '可定位到相关页面检查、撤销修改，或导出时选择标准 PPTX。标准导出可能丢失原生效果。'
            : '此检查覆盖已知风险，字体和渲染效果仍需在目标软件中确认。'}</p>
          {report.issues.length > 0 && <ul>{report.issues.map(issueRow)}</ul>}
          {report.missingPreviews.length > 0 && <>
            <strong>标准导出可能出现占位图</strong>
            <ul>{report.missingPreviews.map(issueRow)}</ul>
          </>}
          {report.importWarnings.length > 0 && <details>
            <summary>原稿导入提示（{report.importWarnings.length}）</summary>
            <ul>{report.importWarnings.map((msg,i) => <li key={i}>{msg}</li>)}</ul>
          </details>}
        </>}
    </div>
    <footer>
      <button onClick={() => setReload(v => v+1)}>重新检查</button>
      <button className="primary-button" disabled={!report || changed || !!error} onClick={() => {onClose(); onExport();}}>导出 PPTX</button>
    </footer>
  </dialog>;
}
