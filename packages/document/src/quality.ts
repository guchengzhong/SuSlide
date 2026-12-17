import { applyBatch, dependenciesFor, DocumentError, type Deck, type Element, type Operation, type Slide, type Style } from './index.ts';
import { geometryBounds, type Bounds } from './geometry.ts';
import { layoutText, resolveRunStyle, textParagraphs } from './text.ts';
import { chartDrawing } from './chart.ts';
import { resolveGeometry } from './connectors.ts';
import { placeholderRole } from './layouts.ts';
import { planSelection } from './commands.ts';
import { measureFontText } from './fontMetrics.ts';

export const qualityEngineVersion = '1.1.0';
export type QualityProfile = 'general' | 'business' | 'academic';
export type QualityKind = 'text-overflow' | 'out-of-bounds' | 'small-text' | 'title-hierarchy' | 'low-contrast' | 'text-overlap' | 'density' | 'missing-title' | 'generic-title' | 'title-style' | 'alignment' | 'spacing' | 'chart-font' | 'chart-truncation' | 'chart-baseline' | 'chart-message';
type Repair = { type: 'grow' | 'bounds' | 'font' | 'style' | 'align' | 'distribute' | 'chart-font' | 'chart-baseline'; size?: number; minimum?: boolean; style?: Partial<Style> };
export type QualityIssue = { id: string; kind: QualityKind; severity: 'error' | 'advice'; slideId: string; objectIds: string[]; title: string; evidence: string; recommendation: string; repair?: Repair; repairable: boolean };
export type QualityAnalysis = { engine: string; profile: QualityProfile; revision: number; slideIds: string[]; issues: QualityIssue[]; totalIssues: number; truncated: boolean; counts: { errors: number; advice: number; repairable: number }; outline: { slideId: string; name: string; title: string; characters: number; objectCount: number; chartCount: number }[] };
export type QualityOptions = { profile?: QualityProfile; objectIds?: string[]; measure?: Parameters<typeof layoutText>[1] };
const profiles = { general: { body: 18, title: 28, density: 550 }, business: { body: 18, title: 28, density: 450 }, academic: { body: 16, title: 26, density: 850 } };
const visible = (slide: Slide) => slide.elements.filter(e => !e.hidden);
const overlap = (a: Bounds, b: Bounds) => Math.max(0, Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
const grouped = (s: Slide, id: string) => s.groups?.some(g => g.objectIds.includes(id));
export function qualityRole(s: Slide, e: Element): 'title' | 'body' {
  const role=placeholderRole(s,e.id);
  if(role)return role==='title'?'title':'body';
  if(/副标题|小标题|标题说明|正文|说明|标签|注释|页脚|subtitle|caption|label|footer|kicker/i.test(e.name))return 'body';
  if(/主标题|页面标题|页标题|^标题$|^title$/i.test(e.name))return 'title';
  return e.geometry.y<220&&/标题|title|heading/i.test(e.name)||e.geometry.y<180&&Math.max(e.style.fontSizePt,...textSizes(e))>=30?'title':'body';
}
function textSizes(e: Element) { return textParagraphs(e).flatMap(p => p.runs.filter(r => r.text.trim()).map(r => resolveRunStyle(e,r.style).fontSizePt)); }
export function contrastRatio(foreground: string, background: string) {
  const luminance = (color: string) => { const channels=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return channels[0]*.2126+channels[1]*.7152+channels[2]*.0722; };
  const a=luminance(foreground),b=luminance(background);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
}
function solidBackground(s: Slide, e: Element): string | undefined {
  if (e.geometry.rotation || e.style.opacity !== 1) return undefined;
  const box=geometryBounds(e.geometry); let color=s.background;
  for(const below of s.elements.slice(0,s.elements.indexOf(e))){
    if(below.hidden || below.type==='line')continue;const bounds=geometryBounds(below.geometry);if(!overlap(box,bounds))continue;
    const contains=bounds.x<=box.x&&bounds.y<=box.y&&bounds.x+bounds.width>=box.x+box.width&&bounds.y+bounds.height>=box.y+box.height;
    if(contains&&below.type==='rect'&&!below.geometry.rotation&&below.style.opacity===1&&(below.style.fillOpacity??1)===1)color=below.style.fill;
    else return undefined;
  }
  return color;
}
function ink(e: Element, measure: Parameters<typeof layoutText>[1]): Bounds | undefined {
  if(e.type!=='text'||e.geometry.rotation||!e.text.trim())return;
  const fragments=layoutText(e,measure).fragments.filter(f=>f.text.trim());if(!fragments.length)return;
  const x=Math.min(...fragments.map(f=>f.x)),y=Math.min(...fragments.map(f=>f.y-f.style.fontSizePt*4/3));
  return {x:e.geometry.x+x,y:e.geometry.y+y,width:Math.max(...fragments.map(f=>f.x+f.width))-x,height:Math.max(...fragments.map(f=>f.y+f.style.fontSizePt*.2))-y};
}
export function diagnoseDeck(deck: Deck, options: QualityOptions = {}): QualityAnalysis {
  const profile=options.profile??'general',policy=profiles[profile],measure=options.measure??((text,style)=>measureFontText(text,style));
  const issues:QualityIssue[]=[],outline:QualityAnalysis['outline']=[],titleSamples:{slide:Slide;element:Element}[]=[];
  const allowed=(id:string)=>!options.objectIds||options.objectIds.includes(id);
  function issue(s:Slide,kind:QualityKind,objects:Element[],title:string,evidence:string,recommendation:string,repair?:Repair,severity:QualityIssue['severity']='advice',suffix=''){
    if(objects.some(e=>!allowed(e.id)))return;
    const repairable=Boolean(repair&&objects.length&&objects.every(e=>!e.locked&&!e.hidden&&!grouped(s,e.id)&&!e.officeFallback));
    issues.push({id:`${kind}:${s.id}:${objects[0]?.id??'page'}:${suffix}`,kind,severity,slideId:s.id,objectIds:objects.map(e=>e.id),title,evidence,recommendation,repair,repairable});
  }
  for(const s of deck.slides){
    const elements=visible(s).filter(e=>allowed(e.id)),texts=elements.filter(e=>e.type==='text'&&e.text.trim()),titles=texts.filter(e=>qualityRole(s,e)==='title');
    const characters=texts.reduce((n,e)=>n+[...e.text].length,0);
    outline.push({slideId:s.id,name:s.name,title:titles[0]?.text.slice(0,160)??'',characters,objectCount:elements.length,chartCount:elements.filter(e=>e.chart).length});
    if(!options.objectIds){
      if(!titles.length)issue(s,'missing-title',[],'未识别到页面标题',`本页有 ${texts.length} 个非空文本框。`,'确认本页核心结论并明确标题角色；标题内容需要结合受众与事实填写。');
      if(titles[0]&&/^(未命名|标题|标题文本|示例标题|title|数据概览)$/i.test(titles[0].text.trim()))issue(s,'generic-title',[titles[0]],'标题仍是通用占位内容',`当前标题：“${titles[0].text.slice(0,80)}”。`,'结合本页证据把标题改为明确主题或结论。');
      if(characters>policy.density)issue(s,'density',texts.slice(0,1),'页面文字较密集',`本页约 ${characters} 个字符；当前用途参考值为 ${policy.density}。`,'核对讲述重点，考虑拆页、分层或把细节移入备注；保持事实与数据完整。');
      if(titles.length===1&&s.layout?.type!=='title'&&s.layout?.type!=='closing'&&deck.slides.indexOf(s)>0)titleSamples.push({slide:s,element:titles[0]});
    }
    const bodySizes=texts.filter(e=>qualityRole(s,e)==='body'&&e.geometry.y<630).map(e=>e.style.fontSizePt).sort((a,b)=>a-b);
    for(const e of elements){
      const bounds=geometryBounds(resolveGeometry(s,e));
      if(bounds.x<-.01||bounds.y<-.01||bounds.x+bounds.width>1280.01||bounds.y+bounds.height>720.01)issue(s,'out-of-bounds',[e],'对象超出页面边界',`可见范围 x=${Math.round(bounds.x)}, y=${Math.round(bounds.y)}, ${Math.round(bounds.width)}×${Math.round(bounds.height)}。`,'确认是否需要出血；普通对象可平移回画布。',!e.connector&&!e.table&&!e.chart?{type:'bounds'}:undefined,'error');
      if(e.type==='text'&&e.text.trim()){
        const sizes=textSizes(e),minimum=Math.min(...sizes),primary=Math.max(...sizes),layout=layoutText(e,measure),role=qualityRole(s,e),smallTitle=role==='title'&&primary<policy.title,desired=smallTitle?policy.title:policy.body;
        if(layout.overflow)issue(s,'text-overflow',[e],'文字超出文本框',`文字估计高度 ${Math.ceil(layout.height)}px，图框高度 ${Math.round(e.geometry.height)}px。`,'优先增高文本框并复查周围留白；文字与字号保留。',!e.geometry.rotation&&layout.height>e.geometry.height?{type:'grow'}:undefined,'error');
        if(minimum<desired&&e.geometry.y<630)issue(s,'small-text',[e],smallTitle?'标题字号偏小':role==='title'?'局部文字字号偏小':'正文字号偏小',`${smallTitle?'主要':'最小'}有效字号 ${smallTitle?primary:minimum}pt，当前用途参考值 ${desired}pt。`,'结合实际放映距离确认；可调整字号并检查是否容纳。',smallTitle&&new Set(sizes).size>1?undefined:{type:'font',size:desired,minimum:true});
        if(role==='title'&&bodySizes.length){const body=bodySizes[Math.floor(bodySizes.length/2)];if(Math.max(...sizes)<body*1.15)issue(s,'title-hierarchy',[e],'标题与正文层级不明显',`标题最大字号 ${Math.max(...sizes)}pt，正文中位字号 ${body}pt。`,'可提高标题字号，保留正文及文字内容。',{type:'font',size:Math.min(144,Math.ceil(body*1.2))});}
        const bg=solidBackground(s,e),colors=[...new Set(textParagraphs(e).flatMap(p=>p.runs.filter(r=>r.text.trim()).map(r=>resolveRunStyle(e,r.style).color)))];
        if(bg){const ratio=Math.min(...colors.map(c=>contrastRatio(c,bg)));if(ratio<3)issue(s,'low-contrast',[e],'文字与已知背景对比偏低',`最小对比约 ${ratio.toFixed(2)}:1，背景 ${bg}。`,'确认品牌与强调意图；可使用对比更高的文字颜色。',colors.length===1&&!e.paragraphs?.some(p=>p.runs.some(r=>r.style?.color))?{type:'style',style:{color:contrastRatio('#17213B',bg)>=contrastRatio('#FFFFFF',bg)?'#17213B':'#FFFFFF'}}:undefined);}
      }
      if(e.chart){
        const o=e.chart.options,size=o.categoryFontSizePt??e.style.fontSizePt;
        if(size<12)issue(s,'chart-font',[e],'图表分类标签字号偏小',`当前分类标签 ${size}pt，参考值 12pt。`,'增大标签后复查是否截断；保留分类、系列和数值。',{type:'chart-font',size:12});
        const rendered=chartDrawing(e).filter(p=>p.kind==='text').map(p=>p.kind==='text'?p.text:'');
        const missing=o.kind!=='pie'?e.chart.categories.filter(c=>!rendered.includes(c)):[];
        if(missing.length)issue(s,'chart-truncation',[e],'网页预览中部分分类标签未完整显示',`${missing.length} 个分类标签被省略或截短，例如“${missing[0].slice(0,60)}”。`,'增大图表或调整标签排布；保留完整数据。');
        if(['bar','horizontalBar'].includes(o.kind)&&(o.valueMin??0)>0&&e.chart.series.every(s=>s.values.every(v=>v>=0)))issue(s,'chart-baseline',[e],'柱形图数值轴起点不是零',`已设置最小值 ${o.valueMin}，所有数据非负。`,'确认表达意图；常规幅度比较可将数值轴起点恢复为零。',{type:'chart-baseline'});
        if(!o.title.trim()||/^(数据概览|图表标题|chart title)$/i.test(o.title.trim()))issue(s,'chart-message',[e],'图表标题尚未表达具体信息',`当前标题：“${o.title||'空'}”；含 ${e.chart.categories.length} 类、${e.chart.series.length} 个系列。`,'根据真实趋势写清主题、单位或结论；单位和业务含义需用户材料支持。');
      }
    }
    const inks=texts.map(e=>({e,bounds:ink(e,measure)})).filter(v=>v.bounds);
    for(let i=0;i<inks.length;i++)for(let j=i+1;j<inks.length;j++){const a=inks[i],b=inks[j];if(overlap(a.bounds!,b.bounds!)>Math.min(a.bounds!.width*a.bounds!.height,b.bounds!.width*b.bounds!.height)*.15)issue(s,'text-overlap',[a.e,b.e],'文字区域可能相互遮挡','估计文字区域相交超过较小区域的 15%。','查看预览确认是否有意叠放，调整位置或排版。',undefined,'advice',b.e.id);}
    const bands:Element[][]=[];
    for(const e of texts.filter(e=>!e.geometry.rotation&&!grouped(s,e.id)&&e.geometry.width>=100)){
      const band=bands.find(b=>Math.abs(b[0].geometry.y-e.geometry.y)<=12&&Math.abs(b[0].geometry.width-e.geometry.width)<=10);
      if(band)band.push(e);else bands.push([e]);
    }
    for(const band of bands.filter(b=>b.length>=3&&b.length<=20)){
      band.sort((a,b)=>a.geometry.x-b.geometry.x);const gaps=band.slice(1).map((e,i)=>e.geometry.x-band[i].geometry.x-band[i].geometry.width);
      if(gaps.some(g=>g<0))continue;
      const ys=band.map(e=>e.geometry.y),offset=Math.max(...ys)-Math.min(...ys);
      if(offset>2)issue(s,'alignment',band,'同排文本框顶部不齐',`同排顶部偏差 ${offset.toFixed(1)}px。`,'确认属于同一排后对齐顶部。',{type:'align'});
      if(Math.max(...gaps)-Math.min(...gaps)>8)issue(s,'spacing',band,'同排文本框间距不一致',`间距范围 ${Math.min(...gaps).toFixed(1)}～${Math.max(...gaps).toFixed(1)}px。`,'保持两端位置，按可见边缘等距分布。',{type:'distribute'});
    }
  }
  if(titleSamples.length>=3)for(const field of ['fontFamily','fontSizePt','color'] as const){
    const counts=new Map<string,{value:Style[typeof field];count:number}>();for(const {element:e} of titleSamples){const key=String(e.style[field]);counts.set(key,{value:e.style[field],count:(counts.get(key)?.count??0)+1});}
    const majority=[...counts.values()].sort((a,b)=>b.count-a.count)[0];if(majority.count<titleSamples.length*2/3)continue;
    for(const {slide:s,element:e} of titleSamples)if(e.style[field]!==majority.value)issue(s,'title-style',[e],'同类内容页标题样式不同',`${majority.count}/${titleSamples.length} 个内容页标题使用 ${field}=${majority.value}；本页为 ${e.style[field]}。`,'确认没有特殊强调用途，再采用同类页的多数样式。',field==='fontSizePt'?{type:'font',size:Number(majority.value)}:{type:'style',style:{[field]:majority.value}},'advice',field);
  }
  const unique=[...new Map(issues.map(i=>[i.id,i])).values()],bounded=unique.slice(0,200);
  return {engine:qualityEngineVersion,profile,revision:deck.revision,slideIds:deck.slides.map(s=>s.id),issues:bounded,totalIssues:unique.length,truncated:unique.length>bounded.length,counts:{errors:unique.filter(i=>i.severity==='error').length,advice:unique.filter(i=>i.severity==='advice').length,repairable:unique.filter(i=>i.repairable).length},outline};
}
/** Content that a formatting repair must preserve, independent of geometry, appearance and version counters. */
export function qualityContent(deck:Deck):string{
  return JSON.stringify({title:deck.title,footer:deck.footer?.text??'',logo:deck.logo?.assetId,slides:deck.slides.map(s=>({id:s.id,name:s.name,notes:s.notes??'',groups:s.groups?.map(g=>({id:g.id,objectIds:g.objectIds})),elements:s.elements.map(e=>({id:e.id,type:e.type,text:e.text,assetId:e.assetId,image:e.image,connector:e.connector,path:e.path,locked:e.locked,hidden:e.hidden,table:e.table?{columns:e.table.columns.map(c=>c.id),rows:e.table.rows.map(r=>({id:r.id,cells:r.cells.map(c=>({id:c.id,text:c.text}))}))}:undefined,chart:e.chart?{kind:e.chart.options.kind,title:e.chart.options.title,categoryTitle:e.chart.options.categoryTitle??'',valueTitle:e.chart.options.valueTitle??'',valueFormat:e.chart.options.valueFormat??'',reverseCategories:e.chart.options.reverseCategories??false,categories:e.chart.categories,series:e.chart.series.map(s=>({id:s.id,name:s.name,values:s.values,plotKind:s.plotKind}))}:undefined}))}))},(_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))):value);
}
function movedIntoObject(before:Deck,after:Deck,ids:string[]){
  for(const s of before.slides)for(const id of ids){const old=s.elements.find(e=>e.id===id),next=after.slides.find(p=>p.id===s.id)?.elements.find(e=>e.id===id);if(!old||!next||JSON.stringify(old.geometry)===JSON.stringify(next.geometry))continue;
    for(const other of visible(s)){if(other.id===id||ids.includes(other.id)||other.type==='line')continue;const o=geometryBounds(resolveGeometry(s,other));if(overlap(geometryBounds(next.geometry),o)>1&&overlap(geometryBounds(old.geometry),o)<=1)return true;}
  }return false;
}
export function planQualityRepair(deck:Deck,issueId:string,options:QualityOptions={}){
  const before=diagnoseDeck(deck,options),issue=before.issues.find(i=>i.id===issueId);
  if(!issue)return {ops:[] as Operation[],readSet:[],issue:null,reason:'该问题已解决或当前范围内不再出现'};
  if(!issue.repairable||!issue.repair)return {ops:[] as Operation[],readSet:[],issue,reason:'此项需要结合内容或版式人工判断'};
  const slide=deck.slides.find(s=>s.id===issue.slideId)!,element=slide.elements.find(e=>e.id===issue.objectIds[0])!,fix=issue.repair,measure=options.measure??((text,style)=>measureFontText(text,style));
  let ops:Operation[]=[];
  if(fix.type==='align'||fix.type==='distribute')ops=planSelection(deck,slide.id,issue.objectIds,fix.type==='align'?{type:'align',alignment:'top',target:'selection'}:{type:'distribute',axis:'x'}).ops;
  else if(fix.type==='bounds'){const b=geometryBounds(element.geometry);if(b.width>1280||b.height>720)return {ops,readSet:[],issue,reason:'对象尺寸超过页面，需要人工决定缩放方式'};ops=[{type:'setGeometry',slideId:slide.id,objectId:element.id,geometry:{x:element.geometry.x+Math.max(0,-b.x)-Math.max(0,b.x+b.width-1280),y:element.geometry.y+Math.max(0,-b.y)-Math.max(0,b.y+b.height-720)}}];}
  else if(fix.type==='chart-font')ops=[{type:'setChartOptions',slideId:slide.id,objectId:element.id,options:{categoryFontSizePt:fix.size}}];
  else if(fix.type==='chart-baseline')ops=[{type:'setChartOptions',slideId:slide.id,objectId:element.id,options:{valueMin:0}}];
  else {
    const proposed=structuredClone(element);
    if(fix.type==='font'){
      proposed.style.fontSizePt=fix.minimum?Math.max(proposed.style.fontSizePt,fix.size!):fix.size!;ops.push({type:'setStyle',slideId:slide.id,objectId:element.id,style:{fontSizePt:proposed.style.fontSizePt}});
      if(proposed.paragraphs?.some(p=>p.runs.some(r=>r.style?.fontSizePt!==undefined))){for(const p of proposed.paragraphs)for(const r of p.runs)if(r.style?.fontSizePt!==undefined)r.style.fontSizePt=fix.minimum?Math.max(r.style.fontSizePt,fix.size!):fix.size!;ops.push({type:'setRichText',slideId:slide.id,objectId:element.id,paragraphs:proposed.paragraphs});}
    }else if(fix.type==='style'){Object.assign(proposed.style,fix.style);ops.push({type:'setStyle',slideId:slide.id,objectId:element.id,style:fix.style!});}
    const height=Math.ceil(layoutText(proposed,measure).height);
    if(height>element.geometry.height)ops.push({type:'setGeometry',slideId:slide.id,objectId:element.id,geometry:{height}});
  }
  try{
    if(!ops.length)return {ops,readSet:[],issue,reason:'当前无需修改'};
    const readSet=dependenciesFor(deck,ops),next=applyBatch(deck,{idempotencyKey:'quality_plan',ops,readSet},{actorRole:'agent'}).deck;
    if(qualityContent(next)!==qualityContent(deck))throw new DocumentError(422,'QUALITY_CONTENT_CHANGED','修复会改变原始内容');
    const after=diagnoseDeck(next,options),oldIds=new Set(before.issues.map(i=>i.id));
    const localOptions={profile:options.profile,measure},localBefore=diagnoseDeck({...deck,slides:[slide]},localOptions),localAfter=diagnoseDeck({...next,slides:next.slides.filter(s=>s.id===slide.id)},localOptions),localIds=new Set(localBefore.issues.map(i=>i.id));
    if(localBefore.truncated||localAfter.truncated)throw new DocumentError(422,'QUALITY_CHECK_LIMIT','当前页问题过多，请先人工整理后重新诊断');
    const blockers=['text-overflow','out-of-bounds','text-overlap','chart-truncation','small-text','title-hierarchy','low-contrast'];
    if(after.issues.some(i=>!oldIds.has(i.id)&&blockers.includes(i.kind))||localAfter.issues.some(i=>!localIds.has(i.id)&&blockers.includes(i.kind))||movedIntoObject(deck,next,issue.objectIds))throw new DocumentError(422,'QUALITY_NEW_LAYOUT_PROBLEM','局部修复会引入新的可读性、溢出或遮挡问题');
    if(after.issues.some(i=>i.id===issue.id))return {ops:[] as Operation[],readSet:[],issue,reason:'当前排版无法通过这项局部修复解决，请人工调整'};
    return {ops,readSet,issue,reason:'保留文字与数据的局部修复',before:before.counts,after:after.counts};
  }catch(error){return {ops:[] as Operation[],readSet:[],issue,reason:error instanceof Error?error.message:'无法生成有效修复'};}
}
export function compareQuality(before:QualityAnalysis,after:QualityAnalysis){
  if(before.engine!==after.engine||before.profile!==after.profile)throw new DocumentError(422,'QUALITY_COMPARISON_MISMATCH','前后诊断需要使用相同引擎和用途');
  const old=new Set(before.issues.map(i=>i.id)),next=new Set(after.issues.map(i=>i.id));
  return {resolved:before.issues.filter(i=>!next.has(i.id)),remaining:after.issues.filter(i=>old.has(i.id)),introduced:after.issues.filter(i=>!old.has(i.id)),before:before.counts,after:after.counts,complete:!before.truncated&&!after.truncated};
}
