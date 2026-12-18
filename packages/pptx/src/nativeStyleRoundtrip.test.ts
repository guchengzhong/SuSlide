import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, defaultFooter, defaultLogoBox, dependenciesFor, makeElement, newDeck, themes, type Deck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { hasActiveTiming, importPptx, refreshSourceTiming } from './import.ts';
import { exportPreservedPptx, preservationIssues } from './roundtrip.ts';
import { ns, parseXml, readXml, relationships, resolvePart, serializeXml } from './archive.ts';
import { xmlChild as child, xmlDescendant as descendant } from './officeXml.ts';

const options = { deckId: 'reopened', sourceId: 'test_source', title: '回写' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
const assets = new Map([['brand', { id:'brand', mime:'image/png', data:png }]]);
const decorations: Operation[] = [
  { type:'setFooter', footer:{ ...defaultFooter, text:'内部 & <讨论>', showSlideNumber:true } },
  { type:'setLogo', logo:{ assetId:'brand', box:defaultLogoBox, opacity:.45, showOnFirstSlide:false } },
];
const apply = (deck:Deck, ops:Operation[]) => applyBatch(deck,{idempotencyKey:'edit',readSet:dependenciesFor(deck,ops),ops}).deck;
const root = '<p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"/></p:par>';
const real = '<p:par><p:cTn id="1" dur="indefinite" nodeType="tmRoot"><p:childTnLst><p:anim><p:cBhvr><p:cTn id="2"/><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cBhvr></p:anim></p:childTnLst></p:cTn></p:par>';
const timing = (timeline:string) => `<p:timing xmlns:p="${ns.p}"><p:tnLst>${timeline}</p:tnLst></p:timing>`;

async function fixture() {
  const initial = newDeck('d','Test','one');
  initial.firstSlideNumber = 7;
  const original = apply(initial,[
    {type:'addElement',slideId:'one',element:makeElement({id:'old',type:'rect'})},
    {type:'addSlide',slideId:'two',name:'第二页',notes:'notes',elements:[makeElement({id:'animated',type:'rect'}),makeElement({id:'plain',type:'text',text:'可删除正文'})]},
  ]);
  const zip = await JSZip.loadAsync(await exportPptx(original,new Map()));
  for (const [i, xml] of [root, real].entries()) {
    const part = `ppt/slides/slide${i+1}.xml`, page = await readXml(zip,part);
    page.documentElement.appendChild(page.importNode(parseXml(timing(xml)).documentElement,true));
    zip.file(part,serializeXml(page));
  }
  const bytes = await zip.generateAsync({type:'nodebuffer'});
  return { zip, bytes, ...await importPptx(bytes,options) };
}

test('空时序根不误报，真实动画、构建列表与未知扩展仍保护，旧源映射能原位校正', async () => {
  const {bytes, deck, source} = await fixture();
  assert.deepEqual(source.slides.map(s=>s.hasTiming), [false,true]);
  assert.equal(source.warnings.filter(w=>w.includes('动画')).length,1);
  assert.equal(hasActiveTiming(parseXml(`<p:timing xmlns:p="${ns.p}"/>`)),false);
  for (const x of [real,'<p:seq/>','<p:extLst/>',root.replace('tmRoot','mainSeq'),root.replace('indefinite','1000')]) {
    assert.equal(hasActiveTiming(parseXml(timing(x))),true);
  }
  assert.equal(hasActiveTiming(parseXml(timing(root).replace('</p:timing>','<p:bldLst><p:bldP spid="2"/></p:bldLst></p:timing>'))),true);
  const legacy = structuredClone(source);
  delete legacy.timingVersion;
  legacy.slides[0].hasTiming = true;
  legacy.warnings.unshift('第 1 页的动画保留在原文件中；编辑器显示静态内容');
  const corrected = await refreshSourceTiming(legacy,bytes);
  assert.deepEqual(corrected.slides.map(s=>s.hasTiming),[false,true]);
  assert.deepEqual(corrected.warnings,source.warnings);
  assert.equal(legacy.slides[0].hasTiming,true);
  const remove = (page:number) => apply(deck,[{type:'deleteElement',slideId:deck.slides[page].id,objectId:deck.slides[page].elements[0].id}]);
  const edited = await exportPreservedPptx(remove(0),new Map(),bytes,legacy);
  assert.equal((await importPptx(edited,options)).deck.slides[0].elements.length,0);
  await assert.rejects(exportPreservedPptx(remove(1),new Map(),bytes,legacy),{code:'PPTX_PRESERVATION_UNSUPPORTED'});
});

test('页脚、页码和 Logo 保真追加，保留原动画、页码起始号、形状 ID 与备注，重新导入不覆盖', async () => {
  const {zip, bytes, deck, source} = await fixture();
  const withBrand = apply(deck,decorations);
  assert.deepEqual(preservationIssues(withBrand,source),[]);
  const saved = await exportPreservedPptx(withBrand,assets,bytes,source);
  const out = await JSZip.loadAsync(saved);
  for (const part of ['ppt/slides/slide1.xml','ppt/notesSlides/notesSlide2.xml','ppt/slideMasters/slideMaster1.xml']) {
    assert.deepEqual(await out.file(part)!.async('nodebuffer'),await zip.file(part)!.async('nodebuffer'));
  }
  const part = 'ppt/slides/slide2.xml';
  const initial = await readXml(zip,part), result = await readXml(out,part);
  assert.equal(serializeXml(descendant(result,'timing')!),serializeXml(descendant(initial,'timing')!));
  assert.equal(serializeXml(descendant(result,'sp')!),serializeXml(descendant(initial,'sp')!));
  assert.match(result.documentElement.textContent ?? '',/内部 & <讨论>/);
  assert.equal(descendant(result,'fld')!.getAttribute('type'),'slidenum');
  assert.equal(descendant(result,'fld')!.textContent,'8');
  const ids = Array.from(result.getElementsByTagNameNS(ns.p,'cNvPr'), x=>x.getAttribute('id'));
  assert.equal(new Set(ids).size,ids.length);
  const rid = descendant(result,'blip')!.getAttributeNS(ns.r,'embed');
  const link = (await relationships(out,part)).find(r=>r.id===rid)!;
  assert.deepEqual(await out.file(resolvePart(part,link.target))!.async('nodebuffer'),png);
  assert.equal(descendant(result,'alphaModFix')!.getAttribute('amt'),'45000');
  const reopened = await importPptx(saved,options);
  assert.equal(reopened.deck.slides.length,2);
  assert.equal(reopened.deck.slides[1].notes,'notes');
  assert.equal(reopened.deck.slides[1].elements.some(e=>e.paragraphs?.some(p=>p.runs.some(r=>r.field==='slideNumber'))),true);
  assert.equal(preservationIssues(apply(reopened.deck,decorations),reopened.source).length,3);
  assert.ok((await exportPreservedPptx(reopened.deck,new Map(),saved,reopened.source)).equals(saved));
});

test('修改母版主题仅变更指定色槽和字体，共享备注主题保留原件', async () => {
  const data = await exportPptx(newDeck('theme_seed','共享主题','one'),new Map());
  const {deck,source} = await importPptx(data,options);
  const theme = { ...themes[2], name:'Forest & <绿>', fonts:{heading:'Arial',body:'Noto Sans CJK SC'} };
  const edited = apply(deck,[{type:'setTheme',theme}]);
  const before = await JSZip.loadAsync(data);
  const bytes = await exportPreservedPptx(edited,new Map(),data,source);
  const after = await JSZip.loadAsync(bytes);
  const masterTheme = async (zip:JSZip, part:string) => resolvePart(part, (await relationships(zip,part)).find(r=>r.type.endsWith('/theme'))!.target);
  const slideMaster = 'ppt/slideMasters/slideMaster1.xml', notesMaster = 'ppt/notesMasters/notesMaster1.xml';
  const basePart = await masterTheme(before,slideMaster), newPart = await masterTheme(after,slideMaster);
  assert.equal(await masterTheme(after,notesMaster),await masterTheme(before,notesMaster));
  assert.notEqual(basePart,newPart);
  assert.equal(await masterTheme(after,source.presentationPart),newPart);
  assert.deepEqual(await after.file(basePart)!.async('nodebuffer'),await before.file(basePart)!.async('nodebuffer'));
  const original = await readXml(before,basePart), native = await readXml(after,newPart);
  assert.equal(native.documentElement.getAttribute('name'),theme.name);
  assert.equal(descendant(child(descendant(native,'clrScheme'),'accent1'),'srgbClr')!.getAttribute('val'),theme.colors.accent.slice(1));
  assert.equal(child(descendant(native,'majorFont'),'latin')!.getAttribute('typeface'),'Arial');
  assert.equal(child(descendant(native,'minorFont'),'ea')!.getAttribute('typeface'),'Noto Sans SC');
  assert.equal(serializeXml(descendant(native,'fmtScheme')!),serializeXml(descendant(original,'fmtScheme')!));
  assert.equal((await importPptx(bytes,options)).deck.slides[0].background,theme.colors.background);
});

test('多母版按关系定位主题，不改写无关主题；结构不全时预检和导出同时阻止', async () => {
  const bytes = await exportPptx(newDeck('multi_master','两套母版','one'),new Map());
  const zip = await JSZip.loadAsync(bytes);
  const extraTheme = 'ppt/theme/second-design.xml', unused = 'ppt/theme/theme9.xml';
  const baseTheme = await zip.file('ppt/theme/theme1.xml')!.async('string');
  zip.file(extraTheme,baseTheme);
  zip.file(unused,baseTheme);
  const master = 'ppt/slideMasters/slideMaster2.xml';
  zip.file(master,await zip.file('ppt/slideMasters/slideMaster1.xml')!.async('string'));
  zip.file('ppt/slideMasters/_rels/slideMaster2.xml.rels',
    `<Relationships xmlns="${ns.rel}"><Relationship Id="rId1" Type="${ns.r}/theme" Target="../theme/second-design.xml"/></Relationships>`);
  const pres = await readXml(zip,'ppt/presentation.xml');
  const masterId = pres.createElementNS(ns.p,'p:sldMasterId');
  masterId.setAttribute('id','2147483659');
  masterId.setAttributeNS(ns.r,'r:id','secondMaster');
  descendant(pres,'sldMasterIdLst')!.appendChild(masterId);
  zip.file('ppt/presentation.xml',serializeXml(pres));
  const rels = await readXml(zip,'ppt/_rels/presentation.xml.rels');
  const rel = rels.createElementNS(ns.rel,'Relationship');
  rel.setAttribute('Id','secondMaster');
  rel.setAttribute('Type',ns.r+'/slideMaster');
  rel.setAttribute('Target','slideMasters/slideMaster2.xml');
  rels.documentElement.appendChild(rel);
  zip.file('ppt/_rels/presentation.xml.rels',serializeXml(rels));
  const types = await readXml(zip,'[Content_Types].xml');
  for (const part of [extraTheme,unused,master]) {
    const type = types.createElementNS(ns.ct,'Override');
    type.setAttribute('PartName','/' + part);
    type.setAttribute('ContentType',part === master ? 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml' : 'application/vnd.openxmlformats-officedocument.theme+xml');
    types.documentElement.appendChild(type);
  }
  zip.file('[Content_Types].xml',serializeXml(types));
  const data = await zip.generateAsync({type:'nodebuffer'});
  const {deck,source} = await importPptx(data,options);
  const edited = apply(deck,[{type:'setTheme',theme:themes[1]}]);
  const result = await JSZip.loadAsync(await exportPreservedPptx(edited,new Map(),data,source));
  assert.equal((await readXml(result,extraTheme)).documentElement.getAttribute('name'),themes[1].name);
  assert.equal(await result.file(unused)!.async('string'),baseTheme);
  assert.equal((await importPptx(await result.generateAsync({type:'nodebuffer'}),options)).deck.slides.length,1);

  zip.file(extraTheme,`<a:theme xmlns:a="${ns.a}" name="missing"><a:themeElements/></a:theme>`);
  const badBytes = await zip.generateAsync({type:'nodebuffer'});
  const imported = await importPptx(badBytes,options);
  const badEdit = apply(imported.deck,[{type:'setTheme',theme:themes[1]}]);
  assert.ok(preservationIssues(badEdit,imported.source).some(i=>i.message.includes('主题')));
  await assert.rejects(exportPreservedPptx(badEdit,new Map(),badBytes,imported.source),{code:'PPTX_PRESERVATION_UNSUPPORTED'});
});

test('非宽屏页的页脚与 Logo 不能放进原稿以外的编辑器留白区', async () => {
  const {zip} = await fixture();
  const doc = await readXml(zip,'ppt/presentation.xml');
  descendant(doc,'sldSz')!.setAttribute('cx',String(960*9525));
  zip.file('ppt/presentation.xml',serializeXml(doc));
  const data = await zip.generateAsync({type:'nodebuffer'});
  const {deck,source} = await importPptx(data,options);
  const edited = apply(deck,decorations);
  assert.ok(preservationIssues(edited,source).some(issue=>issue.message.includes('4:3')));
  await assert.rejects(exportPreservedPptx(edited,assets,data,source),{code:'PPTX_PRESERVATION_UNSUPPORTED'});
});

test('单个直接形状目标允许删除本页无关原生对象，原动画与目标 ID、节点保留，旧映射升级后同样生效', async () => {
  const {bytes,deck,source,zip} = await fixture();
  const mapped = source.slides[1], slide = deck.slides[1];
  assert.equal(mapped.timingTargetShapeId,'2');
  const target = mapped.objects.find(o=>o.shapeId==='2')!;
  const unrelated = mapped.objects.find(o=>o.shapeId!=='2')!;
  const remove = (id:string) => apply(deck,[{type:'deleteElement',slideId:slide.id,objectId:id}]);
  const edited = remove(unrelated.objectIds[0]);
  assert.deepEqual(preservationIssues(edited,source),[]);
  const issues = preservationIssues(remove(target.objectIds[0]),source);
  assert.equal(issues[0].objectId,target.objectIds[0]);
  assert.match(issues[0].message,/动画目标/);
  const old = structuredClone(source);
  old.timingVersion = 1;
  delete old.slides[1].timingTargetShapeId;
  assert.ok(preservationIssues(edited,old).length);
  const fresh = await refreshSourceTiming(old,bytes);
  assert.equal(fresh.slides[1].timingTargetShapeId,'2');
  const saved = await exportPreservedPptx(edited,new Map(),bytes,old);
  const before = await readXml(zip,mapped.part), after = await readXml(await JSZip.loadAsync(saved),mapped.part);
  for (const name of ['sp','timing']) assert.equal(serializeXml(descendant(after,name)!),serializeXml(descendant(before,name)!));
  const reopened = await importPptx(saved,options);
  assert.equal(reopened.source.slides[1].timingTargetShapeId,'2');
  assert.equal(reopened.deck.slides[1].elements.length,1);
});

test('构建列表、未知节点、多个目标、子目标、未映射 ID 均保持整页动画保护', async () => {
  const {zip,source} = await fixture();
  const part = source.slides[1].part;
  const original = await zip.file(part)!.async('string');
  for (const update of [
    original.replace('</p:timing>', '<p:bldLst><p:bldP spid="2"/></p:bldLst></p:timing>'),
    original.replace('</p:timing>', '<p:extLst/></p:timing>'),
    original.replace('<p:spTgt spid="2"/>', '<p:spTgt spid="2"/><p:spTgt spid="3"/>'),
    original.replace('<p:spTgt spid="2"/>', '<p:spTgt spid="2"><p:subSp spid="3"/></p:spTgt>'),
    original.replace('spid="2"', 'spid="1234"'),
  ]) {
    assert.notEqual(update,original);
    zip.file(part,update);
    const bytes = await zip.generateAsync({type:'nodebuffer'});
    const {deck,source: guard} = await importPptx(bytes,options);
    assert.equal(guard.slides[1].timingTargetShapeId,undefined);
    const edited = apply(deck,[{type:'deleteElement',slideId:deck.slides[1].id,objectId:deck.slides[1].elements[1].id}]);
    await assert.rejects(exportPreservedPptx(edited,new Map(),bytes,guard),{code:'PPTX_PRESERVATION_UNSUPPORTED'});
  }
});
