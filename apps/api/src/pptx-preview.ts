import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import type { FilePreviewRequest } from '../../../packages/pptx/src/import.ts';
import type { OfficePreview } from '../../../packages/pptx/src/officeClipboard.ts';
import { loadPptx, readXml, ns } from '../../../packages/pptx/src/archive.ts';
import { previewFontFiles } from './fonts.ts';

const executable='/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
const script=Buffer.from(readFileSync(new URL('./office-preview.ps1',import.meta.url),'utf8')+readFileSync(new URL('./pptx-preview.ps1',import.meta.url),'utf8'),'utf16le').toString('base64');
const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function placeholderPreview(name:string):OfficePreview {
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect x="2" y="2" width="636" height="356" rx="12" fill="#f3f5f8" stroke="#9aa6b8" stroke-width="3" stroke-dasharray="8 5"/><text x="320" y="155" text-anchor="middle" font-family="Noto Sans CJK SC" font-size="25" fill="#44546a">原生对象 · 预览暂不可用</text><text x="320" y="205" text-anchor="middle" font-family="Noto Sans CJK SC" font-size="20" fill="#68748d">${escape(name.slice(0,24))}</text><text x="320" y="255" text-anchor="middle" font-family="Noto Sans CJK SC" font-size="18" fill="#68748d">原生内容保留，可在 WPS 中继续编辑</text></svg>`;
  return {image:new Resvg(svg,{font:{fontFiles:previewFontFiles,loadSystemFonts:true,defaultFontFamily:'Noto Sans SC'}}).render().asPng().toString('base64'),placeholder:true};
}

/** Only the authorized local operator uses WPS. Other imports retain originals with explicit placeholders. */
export function pptxPreview(data:Buffer,allowNative:boolean) {
  let child:ChildProcessWithoutNullStreams|undefined,directory:string|undefined,buffer='',failed=false;
  let pending:{resolve:(value:any)=>void;timer:NodeJS.Timeout}|undefined;
  const placeholders:string[]=[];
  function request(input:unknown):Promise<any>{
    if(!child||failed)return Promise.resolve({});
    return new Promise(resolve=>{const timer=setTimeout(()=>{failed=true;pending=undefined;resolve({});child?.stdin.end();child?.kill();},30000);pending={resolve,timer};child!.stdin.write(JSON.stringify(input)+'\n');});
  }
  async function start(){
    if(child||failed)return;
    const zip=await loadPptx(data);
    for(const name of Object.keys(zip.files).filter(n=>n.endsWith('.rels'))){const doc=await readXml(zip,name);if(Array.from(doc.getElementsByTagNameNS(ns.rel,'Relationship')).some(r=>r.getAttribute('TargetMode')==='External'&&!r.getAttribute('Type')?.endsWith('/hyperlink'))){failed=true;return}}
    directory=await mkdtemp(path.join(tmpdir(),'suslide-pptx-'));
    const file=path.join(directory,'source.pptx');await writeFile(file,data);
    child=spawn(executable,['-NoLogo','-NoProfile','-NonInteractive','-STA','-EncodedCommand',script],{stdio:['pipe','pipe','pipe']});
    const stopped=()=>{failed=true;if(pending){clearTimeout(pending.timer);pending.resolve({});pending=undefined}};
    child.on('error',stopped);child.on('close',stopped);child.stdin.on('error',stopped);child.stderr.resume();child.stdout.setEncoding('utf8');
    child.stdout.on('data',(chunk:string)=>{buffer+=chunk;if(buffer.length>25*1024*1024){stopped();child?.kill();return}let newline:number;while((newline=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,newline).replace(/^\uFEFF/,'');buffer=buffer.slice(newline+1);if(pending){const call=pending;pending=undefined;clearTimeout(call.timer);try{call.resolve(JSON.parse(line))}catch{call.resolve({})}}}});
    const result=await request({file:execFileSync('wslpath',['-w',file],{encoding:'utf8'}).trim()});if(!result.ready)failed=true;
  }
  return {
    placeholders,
    async render(objects:FilePreviewRequest[]):Promise<OfficePreview[]>{
      if(allowNative&&existsSync(executable)&&!failed){try{await start();const result=await request({slideIndex:objects[0].slideIndex,objects});if(result.objects?.length===objects.length&&result.objects.every((o:OfficePreview)=>o.image))return result.objects.map(({image,bounds,anchor}:OfficePreview)=>({image,bounds,anchor}));}catch{failed=true}}
      objects.forEach(o=>placeholders.push(`第 ${o.slideIndex+1} 页：${o.name}`));return objects.map(o=>placeholderPreview(o.name));
    },
    async close(){
      if(child&&!child.killed&&child.exitCode===null){const process=child;await new Promise<void>(resolve=>{const timer=setTimeout(()=>{process.kill();resolve()},30000);process.once('close',()=>{clearTimeout(timer);resolve()});process.stdin.end('{"close":true}\n');});}
      if(directory)await rm(directory,{recursive:true,force:true}).catch(()=>{});
    },
  };
}
