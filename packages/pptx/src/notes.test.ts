import { exportPreservedPptx } from './roundtrip.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, dependenciesFor, makeElement, newDeck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { importPptx } from './import.ts';
import { ns, readXml, serializeXml } from './archive.ts';
test('演讲者备注导出为原生 notesSlide，不进入幻灯片正文，空备注不包含内部版本说明',async()=>{
  const base=newDeck('native_notes','原生备注','page'),ops:Operation[]=[{type:'addElement',slideId:'page',element:makeElement({id:'title',type:'text',text:'正式标题'})},{type:'setNotes',slideId:'page',notes:'开场 & <重点>\n\n下一步 🙂'},{type:'addSlide',slideId:'empty',name:'空备注页面',elements:[]}];
  const d=applyBatch(base,{idempotencyKey:'notes_export',readSet:dependenciesFor(base,ops),ops}).deck,zip=await JSZip.loadAsync(await exportPptx(d,new Map()));
  const note=await zip.file('ppt/notesSlides/notesSlide1.xml')!.async('string'),slide=await zip.file('ppt/slides/slide1.xml')!.async('string');
  assert.match(note, /<p:ph type="body"/);assert.match(note,/开场 &amp; &lt;重点&gt;/);assert.match(note,/下一步 🙂/);assert.doesNotMatch(note,/(?:SuSlide|Mappt) ·|revision/);
  assert.match(slide,/正式标题/);assert.doesNotMatch(slide,/开场|下一步|<重点>/);
  assert.match(await zip.file('ppt/slides/_rels/slide1.xml.rels')!.async('string'),/relationships\/notesSlide/);
  for(const file of Object.values(zip.files).filter(f=>f.name.startsWith('ppt/notesSlides/')&&f.name.endsWith('.xml')))assert.doesNotMatch(await file.async('string'),/(?:SuSlide|Mappt) ·|revision/);
});

test('备注段落中的软换行重新导入后仍能分开显示',async()=>{
  const seed=newDeck('soft_notes','Notes','one');
  const ops:Operation[]=[{type:'setNotes',slideId:'one',notes:'replace this'}];
  const deck=applyBatch(seed,{idempotencyKey:'notes',ops,readSet:dependenciesFor(seed,ops)}).deck;
  const zip=await JSZip.loadAsync(await exportPptx(deck,new Map()));
  const name='ppt/notesSlides/notesSlide1.xml';
  const before=await zip.file(name)!.async('string');
  zip.file(name,before.replace('<a:t>replace this</a:t></a:r>','<a:t>start</a:t></a:r><a:br/><a:r><a:t>second</a:t></a:r>'));
  assert.notEqual(await zip.file(name)!.async('string'),before);
  const loaded=await importPptx(await zip.generateAsync({type:'nodebuffer'}),{deckId:'open',sourceId:'source',title:'Notes'});
  assert.equal(loaded.deck.slides[0].notes,'start\nsecond');
});

test('仅修改或清空讲稿时，沿用备注页、非正文对象、原生格式和母版', async () => {
  const seed = newDeck('notes_native', 'Native notes', 'page');
  const edit = (deck: typeof seed, notes: string) => {
    const ops: Operation[] = [{ type:'setNotes',slideId:deck.slides[0].id,notes }];
    return applyBatch(deck,{ idempotencyKey:'notes',ops,readSet:dependenciesFor(deck,ops) }).deck;
  };
  const original = await JSZip.loadAsync(await exportPptx(edit(seed,'旧讲稿'),new Map()));
  const part = 'ppt/notesSlides/notesSlide1.xml';
  const note = await original.file(part)!.async('string');
  const rich = '<a:r><a:rPr b="1" sz="1900"><a:latin typeface="Courier New"/></a:rPr><a:t>旧讲稿</a:t></a:r>';
  const custom = note.replace(/<a:r><a:rPr[^>]*\/><a:t>旧讲稿<\/a:t><\/a:r>/,rich)
    .replace('</p:spTree>', '<p:sp><p:nvSpPr><p:cNvPr id="90" name="备注页题注"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>不属于讲稿的题注</a:t></a:r></a:p></p:txBody></p:sp></p:spTree>');
  assert.ok(custom.includes(rich));
  original.file(part,custom);
  const raw = await original.generateAsync({ type:'nodebuffer' });
  const options = { deckId:'read_notes',sourceId:'source',title:'Native notes' };
  const { deck,source } = await importPptx(raw,options);
  for (const notes of [' 新的讲稿\n\n第二段','']) {
    const edited = edit(deck,notes);
    const result = await exportPreservedPptx(edited,new Map(),raw,source);
    const after = await JSZip.loadAsync(result);
    assert.deepEqual(Object.keys(after.files).sort(),Object.keys(original.files).sort());
    for (const file of Object.values(original.files).filter(f => !f.dir && f.name !== part)) {
      assert.deepEqual(await after.file(file.name)!.async('nodebuffer'),await file.async('nodebuffer'),file.name);
    }
    const written = await after.file(part)!.async('string');
    assert.match(written,/备注页题注/);
    assert.match(written,/不属于讲稿的题注/);
    assert.match(written,/typeface="Courier New"/);
    assert.equal((await importPptx(result,options)).deck.slides[0].notes,edited.slides[0].notes);
  }
});

test('讲稿改字、插段和清空后保留正确的原生段落、软换行和动态字段', async () => {
  const seed = newDeck('mixed_notes', 'Mixed notes', 'one');
  const edit = (deck: typeof seed, notes: string) => {
    const ops: Operation[] = [{ type: 'setNotes', slideId: deck.slides[0].id, notes }];
    return applyBatch(deck, { idempotencyKey: 'edit', ops, readSet: dependenciesFor(deck, ops) }).deck;
  };
  const part = 'ppt/notesSlides/notesSlide1.xml';
  const zip = await JSZip.loadAsync(await exportPptx(edit(seed, 'fixture'), new Map()));
  const original = await zip.file(part)!.async('string');
  const mixed = [
    '<a:p><a:pPr lvl="1"/><a:r><a:rPr b="1"/><a:t>  alpha </a:t></a:r>',
    '<a:r><a:rPr i="1"/><a:t>green</a:t></a:r><a:br><a:rPr sz="2100"/></a:br>',
    '<a:r><a:rPr u="sng"/><a:t>beta </a:t></a:r>',
    '<a:fld id="{13B1C864-8EDC-4359-A905-44D2489C0701}" type="slidenum"><a:t>7</a:t></a:fld>',
    '<a:br/><a:r><a:t>  alpha </a:t></a:r>',
    '<a:fld id="{13B1C864-8EDC-4359-A905-44D2489C0702}" type="slidenum"><a:rPr i="1"/></a:fld>',
    '<a:endParaRPr lang="en-US"/></a:p>',
  ].join('');
  const fixture = original.replace(/<a:p>[\s\S]*?<\/a:p>/g, p => p.includes('<a:t>fixture</a:t>')
    ? mixed + '<a:p/><a:p><a:r><a:t>old last</a:t></a:r></a:p>' : p);
  assert.notEqual(fixture, original);
  zip.file(part, fixture);
  const raw = await zip.generateAsync({ type: 'nodebuffer' });
  const options = { deckId: 'mixed_import', sourceId: 'source', title: 'Mixed notes' };
  const { deck, source } = await importPptx(raw, options);
  const initial = '  alpha green\nbeta 7\n  alpha \n\nold last';
  assert.equal(deck.slides[0].notes, initial);

  function notesParts(doc: Document) {
    const shapes = Array.from(doc.getElementsByTagNameNS(ns.p, 'sp'));
    const body = shapes.find(s => s.getElementsByTagNameNS(ns.p, 'ph')[0]?.getAttribute('type') === 'body')!;
    return {
      paragraphs: Array.from(body.getElementsByTagNameNS(ns.a, 'p')).map(serializeXml),
      otherShapes: shapes.filter(s => s !== body).map(serializeXml),
      fields: body.getElementsByTagNameNS(ns.a, 'fld').length,
    };
  }
  const input = notesParts(await readXml(zip, part));
  for (const [text, index] of [
    [initial.replace('old last', 'new last'), 0],
    [initial.replace('green', 'blue'), 0],
    ['inserted\n' + initial, 1],
    [initial + '\ninserted', 0],
    ['', 0],
  ] as const) {
    const bytes = await exportPreservedPptx(edit(deck, text), new Map(), raw, source);
    const output = notesParts(await readXml(await JSZip.loadAsync(bytes), part));
    assert.deepEqual(output.otherShapes, input.otherShapes);
    assert.equal((await importPptx(bytes, options)).deck.slides[0].notes, text);
    if (text) {
      assert.equal(output.paragraphs.length, text.includes('inserted') ? 4 : 3);
      assert.equal(output.fields, 2);
      assert.equal(output.paragraphs[index], text.includes('blue')
        ? input.paragraphs[0].replace('green', 'blue') : input.paragraphs[0]);
    } else {
      assert.equal(output.fields, 0);
      assert.equal(output.paragraphs.length, 1);
      assert.doesNotMatch(output.paragraphs[0], /<a:br\b/);
    }
  }
});
