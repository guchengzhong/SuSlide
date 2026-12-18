import { useEffect, useEffectEvent, useState } from 'react';
import { FileUp, AlertCircle } from 'lucide-react';
import { isFileDrag, pptxDragError } from './pptxDrop.ts';

type Props = {
  blocked: string;
  onImport: (file: File) => void;
  notify: (message: string) => void;
};

export function PptxDropZone({ blocked, onImport, notify }: Props) {
  const [hint, setHint] = useState<string | null>(null);

  const handle = useEffectEvent((event: DragEvent, data: DataTransfer) => {
    const dropping = event.type === 'drop';
    if (document.querySelector('dialog[open], [aria-modal="true"]')) {
      data.dropEffect = 'none';
      setHint(null);
      return;
    }
    const error = blocked || pptxDragError(data, dropping);
    if (!dropping) {
      data.dropEffect = error ? 'none' : 'copy';
      setHint(error);
      return;
    }
    setHint(null);
    if (error) {
      notify(error);
      return;
    }
    onImport(data.files[0]);
  });

  useEffect(() => {
    let timeout: number;
    const reset = () => {
      window.clearTimeout(timeout);
      setHint(null);
    };
    const drag = (event: DragEvent) => {
      if (!event.dataTransfer || !isFileDrag(event.dataTransfer)) return;
      // A file dropped on a portal, canvas or modal must never navigate away.
      event.preventDefault();
      window.clearTimeout(timeout);
      if (event.type !== 'drop') timeout = window.setTimeout(reset, 1500);
      handle(event, event.dataTransfer);
    };
    const leave = (event: DragEvent) => {
      if (!event.relatedTarget) reset();
    };
    window.addEventListener('dragenter', drag, true);
    window.addEventListener('dragover', drag, true);
    window.addEventListener('drop', drag, true);
    window.addEventListener('dragleave', leave, true);
    window.addEventListener('dragend', reset, true);
    window.addEventListener('blur', reset);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener('dragenter', drag, true);
      window.removeEventListener('dragover', drag, true);
      window.removeEventListener('drop', drag, true);
      window.removeEventListener('dragleave', leave, true);
      window.removeEventListener('dragend', reset, true);
      window.removeEventListener('blur', reset);
    };
  }, []);

  if (hint === null) return null;
  return <div className="pptx-drop-zone" role="status">
    <div>
      {hint ? <AlertCircle size={24}/> : <FileUp size={24}/>}
      <strong>{hint || '松开即可导入 PPTX'}</strong>
      {!hint && <span>将打开为新文稿，当前文稿保持不变</span>}
    </div>
  </div>;
}
