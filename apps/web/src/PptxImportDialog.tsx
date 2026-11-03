import { useEffect, useRef, useState } from 'react';
import { FileText, LoaderCircle, RefreshCw } from 'lucide-react';
import type { Deck } from '@mappt/document';
import { api } from './api.ts';
import { uid } from './useWorkspace.ts';

type Result={deck:Deck;warnings:string[];previewObjects?:number;placeholderObjects?:number};
export function pptxDialogKey(event:React.KeyboardEvent<HTMLElement>,close:()=>void){
  if(event.key==='Escape'){event.stopPropagation();close()}
  if(event.key==='Tab'){const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));if(buttons.length){event.preventDefault();const i=buttons.indexOf(document.activeElement as HTMLButtonElement);buttons[(i+(event.shiftKey?-1:1)+buttons.length)%buttons.length].focus()}}
}
export function PptxImportDialog({file,workspaceId,userId,onImported,onClose}:{file:File;workspaceId:string;userId:string;onImported:(result:Result)=>Promise<void>;onClose:()=>void}){
  const [error,setError]=useState(''),[retry,setRetry]=useState(0),[phase,setPhase]=useState('正在读取文件…');
  const key=useRef(uid('import')),handlers=useRef({onImported,onClose}),dialog=useRef<HTMLDivElement>(null);handlers.current={onImported,onClose};
  useEffect(()=>{
    const controller=new AbortController();setError('');setPhase('正在读取文件…');dialog.current?.focus();
    void(async()=>{
      if(!/\.pptx$/i.test(file.name)||file.size>25*1024*1024)throw new Error('请选择 25 MB 以内的 PPTX 文件');
      const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error('文件读取失败'));reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.readAsDataURL(file)});
      if(controller.signal.aborted)return;
      setPhase('正在解析页面并准备预览…');
      const result=await api<Result>('/api/imports/pptx',{method:'POST',headers:{'X-Mappt-User':userId},signal:AbortSignal.any([controller.signal,AbortSignal.timeout(180000)]),body:JSON.stringify({name:file.name,data,workspaceId,idempotencyKey:key.current})});
      if(!controller.signal.aborted)await handlers.current.onImported(result);
    })().catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'导入失败')});
    return()=>controller.abort();
  },[file,workspaceId,userId,retry]);
  return <div className="image-crop-backdrop"><div ref={dialog} role="dialog" aria-modal="true" aria-label="导入 PPTX" tabIndex={-1} className="image-crop-dialog pptx-dialog" onKeyDown={e=>pptxDialogKey(e,handlers.current.onClose)}>
    <h2><FileText size={21}/> 导入 PPTX</h2><p>{file.name}</p>
    {error?<p role="alert">{error}</p>:<p role="status"><LoaderCircle size={16} className="spin"/> {phase}</p>}
    <p className="muted">将创建一份新文稿。常规对象可编辑，复杂对象保留原生结构；预览不可用时会明确标注。</p>
    <div className="dialog-actions"><button onClick={onClose}>{error?'关闭':'取消导入'}</button>{error&&<button className="primary-button" onClick={()=>setRetry(n=>n+1)}><RefreshCw size={14}/>重试导入</button>}</div>
  </div></div>;
}
