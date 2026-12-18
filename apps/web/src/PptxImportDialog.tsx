import { useEffect, useRef, useState } from 'react';
import { FileText, LoaderCircle, RefreshCw } from 'lucide-react';
import type { Deck } from '@suslide/document';
import { api, ApiError } from './api.ts';
import { pptxFileError } from './pptxDrop.ts';
import { pptxMime } from '../../../packages/pptx/src/fileFormat.ts';
import { uid } from './useWorkspace.ts';

type Result={deck:Deck;warnings:string[];previewObjects?:number;placeholderObjects?:number};
async function upload(file: File, workspaceId: string, userId: string, key: string, signal: AbortSignal, binary: boolean) {
  const url = '/api/imports/pptx';
  const headers = { 'X-Mappt-User': userId };
  if (binary) {
    try {
      return await api<Result>(url, { method: 'POST', signal, body: file, headers: { ...headers,
        'Content-Type': pptxMime, 'X-Mappt-Filename': encodeURIComponent(file.name),
        'X-Mappt-Workspace': workspaceId, 'Idempotency-Key': key } });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 415) throw error;
    }
  }
  // A session from an older API has no binary-upload capability.
  signal.throwIfAborted();
  const reader = new FileReader();
  const abortRead = () => reader.abort();
  signal.addEventListener('abort', abortRead, { once: true });
  let data: string;
  try {
    data = await new Promise<string>((resolve, reject) => {
      reader.onerror = () => reject(new Error('文件读取失败'));
      reader.onabort = () => reject(signal.reason);
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.readAsDataURL(file);
    });
  } finally { signal.removeEventListener('abort', abortRead); }
  return api<Result>(url, { method: 'POST', signal, headers,
    body: JSON.stringify({ name: file.name, workspaceId, idempotencyKey: key, data }) });
}

export function pptxDialogKey(event:React.KeyboardEvent<HTMLElement>,close:()=>void){
  if(event.key==='Escape'){event.stopPropagation();close()}
  if(event.key==='Tab'){const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));if(buttons.length){event.preventDefault();const i=buttons.indexOf(document.activeElement as HTMLButtonElement);buttons[(i+(event.shiftKey?-1:1)+buttons.length)%buttons.length].focus()}}
}
export function PptxImportDialog({file,workspaceId,userId,onImported,onClose,binary}:{binary:boolean;file:File;workspaceId:string;userId:string;onImported:(result:Result)=>Promise<void>;onClose:()=>void}){
  const [error,setError]=useState(''),[retry,setRetry]=useState(0);
  const key=useRef(uid('import')),handlers=useRef({onImported,onClose}),dialog=useRef<HTMLDivElement>(null);handlers.current={onImported,onClose};
  useEffect(()=>{
    const controller=new AbortController();setError('');dialog.current?.focus();
    void(async()=>{
      const problem = pptxFileError([file]);
      if (problem) throw new Error(problem);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]);
      const result = await upload(file, workspaceId, userId, key.current, signal, binary);
      if(!controller.signal.aborted)await handlers.current.onImported(result);
    })().catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'导入失败')});
    return()=>controller.abort();
  },[file,workspaceId,userId,retry,binary]);
  return <div className="image-crop-backdrop"><div ref={dialog} role="dialog" aria-modal="true" aria-label="导入 PPTX" tabIndex={-1} className="image-crop-dialog pptx-dialog" onKeyDown={e=>pptxDialogKey(e,handlers.current.onClose)}>
    <h2><FileText size={21}/> 导入 PPTX</h2><p>{file.name}</p>
    {error?<p role="alert">{error}</p>:<p role="status"><LoaderCircle size={16} className="spin"/> 正在上传并解析演示文稿…</p>}
    <p className="muted">将创建一份新文稿。常规对象可编辑，复杂对象保留原生结构；预览不可用时会明确标注。</p>
    <div className="dialog-actions"><button onClick={onClose}>{error?'关闭':'取消导入'}</button>{error&&<button className="primary-button" onClick={()=>setRetry(n=>n+1)}><RefreshCw size={14}/>重试导入</button>}</div>
  </div></div>;
}
