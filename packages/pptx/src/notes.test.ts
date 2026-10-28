import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, dependenciesFor, makeElement, newDeck, type Operation } from '@mappt/document';
import { exportPptx } from './index.ts';
test('演讲者备注导出为原生 notesSlide，不进入幻灯片正文，空备注不包含内部版本说明',async()=>{
  const base=newDeck('native_notes','原生备注','page'),ops:Operation[]=[{type:'addElement',slideId:'page',element:makeElement({id:'title',type:'text',text:'正式标题'})},{type:'setNotes',slideId:'page',notes:'开场 & <重点>\n\n下一步 🙂'},{type:'addSlide',slideId:'empty',name:'空备注页面',elements:[]}];
  const d=applyBatch(base,{idempotencyKey:'notes_export',readSet:dependenciesFor(base,ops),ops}).deck,zip=await JSZip.loadAsync(await exportPptx(d,new Map()));
  const note=await zip.file('ppt/notesSlides/notesSlide1.xml')!.async('string'),slide=await zip.file('ppt/slides/slide1.xml')!.async('string');
  assert.match(note, /<p:ph type="body"/);assert.match(note,/开场 &amp; &lt;重点&gt;/);assert.match(note,/下一步 🙂/);assert.doesNotMatch(note,/Mappt ·|revision/);
  assert.match(slide,/正式标题/);assert.doesNotMatch(slide,/开场|下一步|<重点>/);
  assert.match(await zip.file('ppt/slides/_rels/slide1.xml.rels')!.async('string'),/relationships\/notesSlide/);
  for(const file of Object.values(zip.files).filter(f=>f.name.startsWith('ppt/notesSlides/')&&f.name.endsWith('.xml')))assert.doesNotMatch(await file.async('string'),/Mappt ·|revision/);
});
