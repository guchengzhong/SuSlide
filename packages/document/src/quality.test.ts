import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, dependenciesFor, defaultStyle, defaultFooter, makeElement, newDeck, createChart, diagnoseDeck, planQualityRepair, compareQuality, qualityContent, contrastRatio, type Deck, type ElementInput, type Operation } from './index.ts';

function fixture(elements:ElementInput[]){const d=newDeck('quality_deck','Independent material','first'),ops:Operation[]=elements.map(element=>({type:'addElement',slideId:'first',element}));return applyBatch(d,{idempotencyKey:'seed',ops,readSet:dependenciesFor(d,ops)}).deck}
function text(id:string,value:string,y=100,size=24,height=100){return makeElement({id,type:'text',name:y<200?'标题':'正文',text:value,geometry:{x:100,y,width:900,height,rotation:0},style:{...defaultStyle,fontSizePt:size}})}
function fix(d:Deck,kind:string){const issue=diagnoseDeck(d).issues.find(i=>i.kind===kind);assert.ok(issue,kind);const plan=planQualityRepair(d,issue.id);assert.ok(plan.ops.length,plan.reason);return applyBatch(d,{idempotencyKey:'fix',ops:plan.ops,readSet:plan.readSet}).deck}
test('诊断只读并提供技术问题与建议的依据、定位和稳定编号',()=>{
  const d=fixture([text('title','标题',80,16),text('body','内容\n第二行\n第三行',300,24,20)]),saved=structuredClone(d),r=diagnoseDeck(d);
  assert.deepEqual(d,saved);assert.ok(r.issues.some(i=>i.kind==='text-overflow'&&i.severity==='error'&&i.objectIds[0]==='body'));assert.ok(r.issues.some(i=>i.kind==='generic-title'&&!i.repairable));assert.ok(r.issues.every(i=>i.evidence&&i.recommendation));assert.deepEqual(r.issues.map(i=>i.id),diagnoseDeck(d).issues.map(i=>i.id));
});
test('增高解决文字溢出，保留内容与字号；空间不足时给出跳过原因',()=>{
  let d=fixture([text('title','明确结论',80,36),text('body','内容\n第二行\n第三行',300,24,20)]);const after=fix(d,'text-overflow');assert.equal(qualityContent(after),qualityContent(d));assert.equal(after.slides[0].elements[1].style.fontSizePt,24);
  const obstacle=makeElement({id:'obstacle',type:'rect',geometry:{x:100,y:330,width:900,height:250,rotation:0}}),ops:Operation[]=[{type:'addElement',slideId:'first',element:obstacle}];d=applyBatch(d,{idempotencyKey:'obstacle',ops,readSet:dependenciesFor(d,ops)}).deck;
  const issue=diagnoseDeck(d).issues.find(i=>i.kind==='text-overflow')!,plan=planQualityRepair(d,issue.id);assert.equal(plan.ops.length,0);assert.match(plan.reason,/遮挡|空间/);
});
test('提高过小富文字片段时保留原有大字号、粗体和全部文字',()=>{
  const e=text('body','',300,24,120);e.paragraphs=[{runs:[{text:'小字',style:{fontSizePt:11}},{text:'强调',style:{fontSizePt:32,bold:true}}]}];e.text='小字强调';
  const d=fixture([text('title','结论',80,36),e]),after=fix(d,'small-text'),next=after.slides[0].elements[1];
  assert.equal(next.paragraphs![0].runs[0].style!.fontSizePt,18);assert.equal(next.paragraphs![0].runs[1].style!.fontSizePt,32);assert.equal(next.paragraphs![0].runs[1].style!.bold,true);assert.equal(qualityContent(d),qualityContent(after));
});
test('锁定、组合和未知背景不会被当作可直接修复的目标',()=>{
  const e=text('locked','小标题',80,12);e.locked=true;const image=makeElement({id:'photo',type:'image',assetId:'asset_placeholder',geometry:{x:0,y:0,width:1280,height:720,rotation:0}}),onPhoto=text('white','白色文字',300,24);onPhoto.style.color='#FFFFFF';
  const d=fixture([image,e,onPhoto]);assert.ok(diagnoseDeck(d).issues.filter(i=>i.objectIds.includes('locked')).every(i=>!i.repairable));assert.ok(!diagnoseDeck(d).issues.some(i=>i.kind==='low-contrast'&&i.objectIds.includes('white')));
});
test('低对比文字修复采用已知背景，颜色度量有明确依据',()=>{
  const e=text('title','低对比',80,36);e.style.color='#EEEEEE';const d=fixture([e]),after=fix(d,'low-contrast');assert.ok(contrastRatio(after.slides[0].elements[0].style.color,'#FFFFFF')>=3);assert.equal(qualityContent(d),qualityContent(after));
});
test('对齐与等距分布规划复用共享内核并保留内容',()=>{
  const items=[text('a','甲',300),text('b','乙',305),text('c','丙',300)];items.forEach((e,i)=>{e.geometry.x=[100,400,760][i];e.geometry.width=200});const d=fixture([text('title','并列内容',80,36),...items]);
  const aligned=fix(d,'alignment'),spaced=fix(aligned,'spacing');assert.equal(qualityContent(d),qualityContent(spaced));assert.ok(!diagnoseDeck(spaced).issues.some(i=>i.kind==='alignment'||i.kind==='spacing'));
});
test('图表标签字号与零基线可修复，系列、分类、数值保持原样',()=>{
  const chart=createChart('chart','bar',()=> 'series');chart.chart!.options.categoryFontSizePt=10;chart.chart!.options.valueMin=20;chart.chart!.options.title='季度统计';
  const d=fixture([text('title','季度增长',60,36),chart]),first=fix(d,'chart-font'),after=fix(first,'chart-baseline');assert.equal(qualityContent(d),qualityContent(after));assert.equal(after.slides[0].elements[1].chart!.options.valueMin,0);assert.equal(compareQuality(diagnoseDeck(d),diagnoseDeck(after)).resolved.length,2);
});
test('同类页标题多数样式可诊断，封面特殊样式保留',()=>{
  let d=fixture([text('cover','封面',80,48)]);const ops:Operation[]=[0,1,2].map(i=>({type:'addSlide',slideId:'page_'+i,name:'内容页',elements:[text('heading_'+i,'不同内容 '+i,80,i===2?21:32)]}));d=applyBatch(d,{idempotencyKey:'pages',ops,readSet:dependenciesFor(d,ops)}).deck;
  const issue=diagnoseDeck(d).issues.find(i=>i.kind==='title-style')!,plan=planQualityRepair(d,issue.id);assert.ok(plan.ops.length);const after=applyBatch(d,{idempotencyKey:'uniform',ops:plan.ops,readSet:plan.readSet}).deck;assert.equal(after.slides[0].elements[0].style.fontSizePt,48);assert.equal(after.slides[3].elements[0].style.fontSizePt,32);
});
test('密度和故事提示不自动删内容，内容指纹识别文字数据变化且忽略JSON属性顺序',()=>{
  const d=fixture([text('title','主题',80,36),text('body','资料与事实。'.repeat(100),220,18,400)]),report=diagnoseDeck(d,{profile:'business'}),academic=diagnoseDeck(d,{profile:'academic'});assert.ok(report.issues.some(i=>i.kind==='density'&&!i.repairable));assert.ok(!academic.issues.some(i=>i.kind==='density'));
  const reversed=JSON.parse(JSON.stringify(d,(_key,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).reverse()):v));assert.equal(qualityContent(reversed),qualityContent(d));reversed.slides[0].elements[0].text='别的事实';assert.notEqual(qualityContent(reversed),qualityContent(d));
});
test('图表标题、轴文字、类型与页脚同样属于受保护内容',()=>{
  const chart=createChart('chart','bar',()=> 'series'),d=fixture([text('title','标题内容',80,36),chart]);
  for(const field of ['title','categoryTitle','valueTitle','valueFormat'] as const){const next=structuredClone(d);next.slides[0].elements[1].chart!.options[field]='虚构内容';assert.notEqual(qualityContent(next),qualityContent(d),field)}
  const type=structuredClone(d);type.slides[0].elements[1].chart!.options.kind='line';assert.notEqual(qualityContent(type),qualityContent(d));
  const footer={...d,footer:{...defaultFooter,text:'新增的页脚内容'}};assert.notEqual(qualityContent(footer),qualityContent(d));
});
test('副标题说明和卡片小标题按辅助正文检查，不误用页面主标题阈值',()=>{
  const subtitle=text('subtitle','副标题说明',239,21,100);subtitle.name='副标题说明';const card=text('card','卡片标题',450,21,80);card.name='卡片标题';const d=fixture([text('main','主标题',80,42),subtitle,card]);
  assert.ok(!diagnoseDeck(d).issues.some(i=>i.objectIds.some(id=>['subtitle','card'].includes(id))&&['small-text','title-hierarchy'].includes(i.kind)));
});
test('富文本主标题保留不同字号层级，辅助片段不强制放大到主标题字号',()=>{
  const heading=text('heading','',70,48,180);heading.paragraphs=[{runs:[{text:'主标题',style:{fontSizePt:48}}]},{runs:[{text:'辅助说明',style:{fontSizePt:21}}]}];heading.text='主标题\n辅助说明';const d=fixture([heading]);
  assert.ok(!diagnoseDeck(d).issues.some(i=>i.kind==='small-text'));
});
test('比较拒绝不同用途或引擎口径，不能靠降低检查标准伪造改善',()=>{
  const d=fixture([text('title','主题',80,36)]),before=diagnoseDeck(d,{profile:'business'});
  assert.throws(()=>compareQuality(before,diagnoseDeck(d,{profile:'academic'})),/相同引擎和用途/);
  assert.throws(()=>compareQuality(before,{...before,engine:'previous'}),/相同引擎和用途/);
});
