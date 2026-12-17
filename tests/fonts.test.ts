import test from 'node:test';
import assert from 'node:assert/strict';
import { Resvg } from '@resvg/resvg-js';
import { createTable, defaultStyle, layoutText, makeElement, resolveRunStyle, tableLayout } from '@suslide/document';
import { measurePreviewText, previewFontFamily, previewFontFiles } from '../apps/api/src/fonts.ts';

test('服务端使用实际的比例字宽，窄字标题不被固定字宽估算错误折行',()=>{
  const style=resolveRunStyle({style:{...defaultStyle,fontFamily:'Arial',fontSizePt:20}});
  assert.ok(measurePreviewText('W',style)>measurePreviewText('i',style)*2);
  const text=makeElement({id:'text',type:'text',text:'iiiiiiiiii',style:{...defaultStyle,fontFamily:'Arial',fontSizePt:20},geometry:{x:0,y:0,width:100,height:100,rotation:0}});
  assert.equal(new Set(layoutText(text,measurePreviewText).fragments.map(f=>f.y)).size,1);
  assert.ok(new Set(layoutText({...text,text:'WWWWWWWWWW'},measurePreviewText).fragments.map(f=>f.y)).size>1);
});
test('兼容字体映射保留源名称，中文、粗体和斜体使用所发布字体的度量',()=>{
  assert.equal(previewFontFamily('Arial'),'Arimo');assert.equal(previewFontFamily('Noto Sans CJK SC'),'Noto Sans SC');
  const style=resolveRunStyle({style:{...defaultStyle,fontFamily:'Arial',fontSizePt:18}});
  for(const bold of [false,true])for(const italic of [false,true])assert.ok(Number.isFinite(measurePreviewText('Styled text 0123',{...style,bold,italic})));
  const chinese={...style,fontFamily:'Noto Sans CJK SC'};
  assert.equal(measurePreviewText('中文',chinese),48);
  assert.equal(style.fontFamily,'Arial');
});

test('Arial 紧凑行距和常用中英文字体行距保留实际字形下伸部，不靠额外行高掩盖裁切',()=>{
  for(const [fontFamily,lineHeight] of [['Arial',1],['Arial',1.8],['Noto Sans SC',1.2],['Noto Sans SC',1.8]] as const){
    let id=0;const e=createTable('descenders',1,1,()=>`part_${++id}`,[['gyjp']]);
    e.geometry={x:0,y:0,width:120,height:24*lineHeight,rotation:0};e.style.fontFamily=fontFamily;e.style.fontSizePt=18;e.style.bold=false;
    e.table!.options.headerRows=0;e.table!.options.padding=0;e.table!.rows[0].cells[0].style={lineHeight,valign:'top'};
    const cell=tableLayout(e)[0],fragments=cell.text.fragments;
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">${fragments.map(f=>`<text x="${f.x}" y="${f.y}" font-family="${previewFontFamily(fontFamily)}" font-size="24">${f.text}</text>`).join('')}</svg>`;
    const image=new Resvg(svg,{font:{loadSystemFonts:false,fontFiles:previewFontFiles,defaultFontFamily:'Noto Sans SC'}}).render(),pixels=image.pixels,ink:number[]=[];
    for(let y=0;y<image.height;y++)if(Array.from({length:image.width},(_,x)=>pixels[(y*image.width+x)*4+3]).some(alpha=>alpha>16))ink.push(y);
    assert.ok(ink.length>10);assert.ok(ink.at(-1)!<cell.height,`${fontFamily}/${lineHeight}: glyph extends below ${cell.height}px`);
  }
});
