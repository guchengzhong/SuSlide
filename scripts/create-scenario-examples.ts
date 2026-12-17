import fs from 'node:fs';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { createChart, createTable, defaultFooter, defaultStyle, dependenciesFor, makeElement, themes, type Deck, type ElementInput, type Geometry, type Operation, type Style, type Theme } from '@suslide/document';

const root=path.resolve(import.meta.dirname,'..'),file=path.join(root,'.local/scenario-examples.json'),base='http://127.0.0.1:3001';
const headers={Authorization:`Bearer ${process.env.SUSLIDE_EDITOR_TOKEN}`,'Content-Type':'application/json'};
type Example={key:string;deckId:string;title:string;versionId?:string;refs:Record<string,string>;assets:Record<string,string>};
type Manifest={workspaceId:string;workspaceName:string;examples:Example[];materials:string};
let manifest:Manifest=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{workspaceId:'',workspaceName:'示例与验收',examples:[],materials:'原创示意插画、原创讲解文字与虚构示例数据'};
async function call(route:string,body?:unknown){const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)}),data=await r.json();if(!r.ok)throw new Error(data.message??'Example setup failed');return data}
async function exists(route:string){const r=await fetch(base+route,{headers});if(r.status===404)return false;if(!r.ok)throw new Error('Cannot verify existing example');return true}
function save(){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(manifest,null,2)+'\n',{mode:0o600})}
const rect=(x:number,y:number,width:number,height:number):Geometry=>({x,y,width,height,rotation:0});
function toolkit(theme:Theme,prefix:string){
  let serial=0;const fresh=()=>`${prefix}_part_${++serial}`;
  const text=(id:string,name:string,content:string,g:Geometry,size:number,role:'heading'|'text'|'accent'='text',bold=false,style:Partial<Style>={})=>makeElement({id,name,type:'text',text:content,geometry:g,style:{...defaultStyle,color:theme.colors[role],fontSizePt:size,bold,theme:{color:role,fontFamily:bold?'heading':'body'},...style}});
  const box=(id:string,g:Geometry,fill:string,opacity=1)=>makeElement({id,name:'装饰色块',type:'roundRect',geometry:g,style:{...defaultStyle,fill,stroke:fill,strokeWidth:0,opacity,theme:{}}});
  return {text,box,fresh};
}
const footer=(text:string,color:string):Operation=>({type:'setFooter',footer:{...defaultFooter,text,color,fontSizePt:10,showSlideNumber:true,showOnFirstSlide:true}});
function sceneSvg(kind:string){
  const sky=kind==='city'?['#17213B','#7279B8']:kind==='coast'?['#76BDDA','#FDE3B9']:['#E7ADA0','#F6E4C9'];
  let shapes='';
  if(kind==='city'){
    shapes='<circle cx="1240" cy="200" r="130" fill="#FFD5A0"/><path d="M0 690 Q450 620 900 700 T1600 670 V900 H0Z" fill="#243F59"/>';
    for(const [i,x] of [80,260,440,630,800,990,1200,1400].entries()){const top=290+(i%3)*90;shapes+=`<rect x="${x}" y="${top}" width="140" height="${740-top}" rx="5" fill="${i%2?'#243150':'#182540'}"/>`;for(let r=0;r<5;r++)for(let c=0;c<3;c++)shapes+=`<rect x="${x+18+c*36}" y="${top+24+r*60}" width="13" height="24" fill="#F4C98D" opacity="${(r+c)%3===0?.8:.28}"/>`}
    shapes+='<path d="M0 810 Q400 750 820 825 T1600 800" fill="none" stroke="#8CA5B6" stroke-width="8" opacity=".35"/>';
  }else if(kind==='coast')shapes='<circle cx="1250" cy="165" r="95" fill="#FFF2D1"/><path d="M0 430 Q500 370 950 450 T1600 430 V900 H0Z" fill="#4F9BB6"/><path d="M0 570 Q550 460 1020 590 T1600 530 V900 H0Z" fill="#277A98"/><path d="M0 820 Q320 610 700 730 T1600 670 V900 H0Z" fill="#F4DAB3"/><path d="M0 800 Q320 590 700 710 T1600 650" fill="none" stroke="#E9F3EB" stroke-width="24"/><path d="M0 900V770Q160 720 310 900Z" fill="#356B66"/>';
  else shapes='<circle cx="1180" cy="170" r="110" fill="#FFF1D2"/><path d="M0 660L340 240L650 610L1030 300L1600 680V900H0Z" fill="#728B92"/><path d="M0 790L500 420L880 750L1320 430L1600 760V900H0Z" fill="#3F6E73"/><path d="M0 890Q400 650 790 830T1600 760V900H0Z" fill="#214D55"/><path d="M600 900Q800 720 1100 700" fill="none" stroke="#E4D6B9" stroke-width="20" opacity=".8"/>';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="${sky[0]}"/><stop offset="1" stop-color="${sky[1]}"/></linearGradient></defs><rect width="1600" height="900" fill="url(#sky)"/>${shapes}</svg>`;
}
async function imageAssets(example:Example){for(const kind of ['city','coast','mountain']){if(example.assets[kind])continue;const bytes=new Resvg(sceneSvg(kind)).render().asPng(),asset=await call('/api/assets',{deckId:example.deckId,name:`原创示意插画-${kind}.png`,mime:'image/png',data:Buffer.from(bytes).toString('base64')});example.assets[kind]=asset.id;save()}}
function report(deck:Deck){
  const p=themes[0],{text,box,fresh}=toolkit(p,'report'),first=deck.slides[0].id;
  const cover:ElementInput[]=[text('report_cover_title','运营封面标题','让交付节奏，看得更清楚',rect(80,115,1120,100),40,'heading',true),text('report_cover_subtitle','运营封面副标题','季度运营观察  /  2026 Q3',rect(85,225,1000,60),22),box('report_cover_accent',rect(85,85,90,8),p.colors.accent)];
  for(const [i,item]of [['96','交付件数','虚构示例数据'],['81%','任务完成率','较对照提高 7 个百分点'],['1.8 天','平均响应时长','从 2.4 天缩短至 1.8 天']].entries()){const x=85+i*380;cover.push(box(`report_card_${i}`,rect(x,365,350,215),p.colors.softAccent),text(`report_value_${i}`,'核心指标',item[0],rect(x+25,390,300,110),58,'accent',true),text(`report_label_${i}`,'指标名称',item[1],rect(x+25,505,300,40),19,'heading',true),text(`report_hint_${i}`,'指标说明',item[2],rect(x+25,550,300,25),11))}
  const table=createTable('report_metrics_table',4,3,fresh,[['指标','本期','对照'],['交付件数','96','82'],['完成率','81%','74%'],['响应时长','1.8 天','2.4 天']]);table.geometry=rect(790,205,410,330);table.style.fontSizePt=17;
  const line=createChart('report_trend_chart','line',fresh);line.geometry=rect(80,190,650,390);line.chart!.categories=['第 1 周','第 2 周','第 3 周','第 4 周'];line.chart!.series=[{id:fresh(),name:'本期',values:[18,24,26,28]},{id:fresh(),name:'对照',values:[16,20,22,24]}];line.chart!.options={...line.chart!.options,title:'每周交付件数',labels:true};
  const pie=createChart('report_share_chart','pie',fresh);pie.geometry=rect(90,190,650,410);pie.chart!.categories=['模板制作','内容改写','协作评审'];pie.chart!.series=[{id:fresh(),name:'占比',values:[55,30,15]}];pie.chart!.options={...pie.chart!.options,title:'任务类型构成（%）',labels:true};
  const body=text('report_structure_body','结构分析','模板制作占 55%\n内容改写占 30%\n协作评审占 15%\n\n下一步：减少重复制作，扩大复用。',rect(810,235,385,340),23);
  const ops:Operation[]=[{type:'renameSlide',slideId:first,name:'运营总览'},{type:'setNotes',slideId:first,notes:'这些数字为虚构验收数据。先解释规模，再说明完成率和响应时间。'},...cover.map(element=>({type:'addElement' as const,slideId:first,element})),{type:'setLayout',slideId:first,layout:{type:'title',slots:{title:'report_cover_title',subtitle:'report_cover_subtitle'}}},
    {type:'addSlide',slideId:'report_trend',name:'趋势与明细',themeBackground:true,notes:'每周本期之和为 96，对照之和为 82，与右侧表格交付件数对应。',elements:[text('report_trend_title','趋势标题','增长来自每一周的稳定交付',rect(80,65,1120,95),34,'heading',true),text('report_trend_body','趋势说明','两组周数据之和与明细表一致。数字仅用于演示。',rect(85,600,1110,45),17),line,table],layout:{type:'data',slots:{title:'report_trend_title',body:'report_trend_body',data:table.id}}},
    {type:'addSlide',slideId:'report_structure',name:'构成与行动',themeBackground:true,elements:[text('report_structure_title','构成标题','从结构里，找到下一步行动',rect(80,65,1120,95),34,'heading',true),pie,body]},footer('示例数据 · 非真实业务统计',p.colors.text),{type:'setTheme',theme:p}];
  return {ops,refs:{title:'report_cover_title',table:table.id,line:line.id,pie:pie.id,summary:'report_structure_body'}};
}
function teaching(deck:Deck){
  const p=themes[2],{text,box}=toolkit(p,'teach'),first=deck.slides[0].id;
  const elements:ElementInput[]=[text('teach_cover_title','教学标题','二分查找：每次排除一半',rect(80,105,1120,100),40,'heading',true),text('teach_cover_intro','课程目标','算法入门  /  用两次比较，从七个有序数字中找到 23。',rect(85,220,1100,65),22),text('teach_target','查找目标','查找目标：23',rect(85,335,1080,50),24,'accent',true)];
  for(const [i,value]of [2,5,8,12,16,23,38].entries()){const x=85+i*160;elements.push(box(`teach_number_box_${i}`,rect(x,420,140,105),i===3?p.colors.accent:p.colors.softAccent),text(`teach_number_${i}`,'有序数组元素',String(value),rect(x,444,140,65),30,'heading',true,{align:'center',...(i===3?{color:'#FFFFFF',theme:{fontFamily:'heading'}}:{})}),text(`teach_index_${i}`,'数组下标',String(i),rect(x,545,140,30),13,'text',false,{align:'center'}))}
  const flow:ElementInput[]=[text('teach_flow_title','流程标题','把比较，变成一个可重复的决策',rect(80,65,1120,100),34,'heading',true)];
  const groups:{id:string;name:string;objectIds:string[]}[]=[];
  for(const [i,item]of [['准备有序数组','维护左右边界'],['取中间位置','mid = left +\n(right - left) / 2'],['比较目标值','相等时返回位置'],['缩小查找区间','目标较大向右，较小向左']].entries()){const x=85+i*295;flow.push(box(`teach_step_${i}`,rect(x,255,245,110),p.colors.softAccent),text(`teach_step_text_${i}`,'流程步骤',item[0],rect(x+10,285,225,55),23,'heading',true,{align:'center'}),text(`teach_step_hint_${i}`,'流程说明',item[1],rect(x,405,245,110),16,'text',false,{align:'center'}));groups.push({id:`teach_group_${i}`,name:item[0],objectIds:[`teach_step_${i}`,`teach_step_text_${i}`]})}
  for(let i=0;i<3;i++)flow.push(makeElement({id:`teach_arrow_${i}`,name:'流程连接线',type:'line',connector:{start:{objectId:`teach_step_${i}`,anchor:'right'},end:{objectId:`teach_step_${i+1}`,anchor:'left'},endArrow:true},style:{...defaultStyle,stroke:p.colors.accent,strokeWidth:3,theme:{stroke:'accent'}}}));
  const rich=text('teach_summary_body','学习要点','',rect(95,215,540,380),24);rich.paragraphs=[{runs:[{text:'适用条件：',style:{bold:true}},{text:'数据有序。'}],list:'bullet',spaceAfterPt:18},{runs:[{text:'循环不变量：',style:{bold:true}},{text:'若目标存在，它始终位于当前区间。'}],list:'bullet',spaceAfterPt:18},{runs:[{text:'每次比较排除一半候选。',style:{color:p.colors.accent,bold:true}}],list:'bullet',level:1,spaceAfterPt:18},{runs:[{text:'空区间意味着目标不存在。'}],list:'bullet',spaceAfterPt:18}];rich.text=rich.paragraphs.map(p=>p.runs.map(r=>r.text).join('')).join('\n');
  const ops:Operation[]=[{type:'renameSlide',slideId:first,name:'从示例出发'},...elements.map(element=>({type:'addElement' as const,slideId:first,element})),{type:'setNotes',slideId:first,notes:'先让读者指出中间值 12，再排除左半区间。接着在 16、23、38 中选到 23。'},
    {type:'addSlide',slideId:'teach_flow',name:'比较与缩小',themeBackground:true,elements:flow,groups,notes:'移动任一流程卡片，连接线仍应保持附着。强调每一步只处理当前有效区间。'},
    {type:'addSlide',slideId:'teach_summary',name:'条件与复杂度',themeBackground:true,elements:[text('teach_summary_title','总结标题','记住条件，也记住为什么有效',rect(80,65,1120,100),34,'heading',true),rich,box('teach_complexity_card',rect(710,225,485,315),p.colors.softAccent),text('teach_complexity','复杂度说明','时间 O(log n)\n\n空间 O(1)',rect(755,285,400,220),32,'accent',true)],layout:{type:'columns',slots:{title:'teach_summary_title',body:rich.id,body2:'teach_complexity'}}},footer('算法讲解示例 · 原创说明文字',p.colors.text),{type:'setTheme',theme:p}];
  return {ops,refs:{title:'teach_cover_title',flow:'teach_step_1',flowText:'teach_step_text_1',connector:'teach_arrow_0',rich:rich.id}};
}
function pictures(deck:Deck,assets:Record<string,string>){
  const p=themes[3],{text,box}=toolkit(p,'photo'),first=deck.slides[0].id;
  const image=(id:string,kind:string,g:Geometry)=>makeElement({id,name:'原创场景插画',type:'image',assetId:assets[kind],image:{fit:'cover',crop:{x:0,y:0,width:1,height:1}},geometry:g});
  const cover:ElementInput[]=[image('photo_cover_image','city',rect(0,0,1280,720)),box('photo_cover_shade',rect(0,0,730,720),'#102033',.82),text('photo_cover_title','项目封面标题','山海之间\n视觉叙事项目',rect(85,160,660,205),46,'heading',true),text('photo_cover_subtitle','项目封面说明','从城市、海岸与山野出发，\n组织一组画面的叙事节奏。',rect(90,420,620,100),23),text('photo_cover_tag','素材说明','原创示意插画  /  示例项目',rect(90,90,650,45),15,'accent')];
  const gallery:ElementInput[]=[text('photo_gallery_title','画廊标题','三种场景，一套叙事语言',rect(80,65,1120,100),36,'heading',true)];
  for(const [i,item]of [['city','城市','秩序、灯光与几何层次'],['coast','海岸','流动、留白与柔和色彩'],['mountain','山野','纵深、轮廓与稳定节奏']].entries()){const x=80+i*385;gallery.push(image(`photo_gallery_${i}`,item[0],rect(x,220,350,270)),text(`photo_caption_${i}`,'画廊说明',item[1],rect(x,525,350,55),25,'heading',true),text(`photo_caption_body_${i}`,'画面描述',item[2],rect(x,595,350,40),15))}
  const ops:Operation[]=[{type:'renameSlide',slideId:first,name:'项目封面'},...cover.map(element=>({type:'addElement' as const,slideId:first,element})),{type:'setNotes',slideId:first,notes:'素材是自绘 SVG 转成的原始 PNG，用于验证图文介绍、裁剪和原图保留，不是外部照片。'},
    {type:'addSlide',slideId:'photo_gallery',name:'场景画廊',themeBackground:true,elements:gallery},
    {type:'addSlide',slideId:'photo_story',name:'从画面到故事',themeBackground:true,notes:'先展示画面，再解释选择；保留素材原图，可以重新裁剪和替换。',elements:[text('photo_story_title','图文标题','用一组画面，讲清项目的气质',rect(80,65,1120,100),34,'heading',true),image('photo_story_image','coast',rect(80,215,700,385)),text('photo_story_body','项目叙事','目标\n让不同画面拥有统一的节奏。\n\n方法\n控制配色，交替使用远景与细节。\n\n交付\n一份可以继续编辑的图文演示。',rect(845,220,355,420),21)],layout:{type:'picture',slots:{title:'photo_story_title',body:'photo_story_body',picture:'photo_story_image'}}},footer('原创示意素材 · 非真实客户项目',p.colors.text),{type:'setTheme',theme:p}];
  return {ops,refs:{title:'photo_cover_title',hero:'photo_cover_image',image:'photo_story_image',body:'photo_story_body'}};
}
async function versionTwo(deckId:string){let before:number|undefined;for(;;){const r=await call(`/api/decks/${deckId}/versions?limit=100${before?'&beforeRevision='+before:''}`),v=r.versions.find((v:{revision:number})=>v.revision===2);if(v)return v.id;if(!r.nextBeforeRevision)throw new Error('Example baseline version missing');before=r.nextBeforeRevision}}
if(!process.env.SUSLIDE_EDITOR_TOKEN)throw new Error('Run with the private local .env file');
if(!manifest.workspaceId){const w=await call('/api/workspaces',{name:manifest.workspaceName});manifest.workspaceId=w.id;save()}
for(const [key,title]of [['report','示例｜数据汇报：季度运营观察'],['teaching','示例｜教学讲解：二分查找'],['pictures','示例｜图文介绍：山海之间']]){
  let example=manifest.examples.find(e=>e.key===key);
  if(example&&await exists(`/api/decks/${example.deckId}`)&&example.versionId){console.log(`保留已有示例：${example.title}`);continue}
  if(!example||!await exists(`/api/decks/${example.deckId}`)){const d=await call('/api/decks',{workspaceId:manifest.workspaceId,title});example={key,title,deckId:d.id,refs:{},assets:{}};manifest.examples=manifest.examples.filter(e=>e.key!==key);manifest.examples.push(example);save()}
  if(key==='pictures')await imageAssets(example);
  const deck=await call(`/api/decks/${example.deckId}`) as Deck,built=key==='report'?report(deck):key==='teaching'?teaching(deck):pictures(deck,example.assets);example.refs=built.refs;
  if(deck.revision===1&&deck.slides.length===1&&!deck.slides[0].elements.length)await call(`/api/decks/${deck.id}/operations`,{idempotencyKey:`scenario_${key}_v1`,readSet:dependenciesFor(deck,built.ops),ops:built.ops});
  example.versionId=await versionTwo(example.deckId);save();console.log(`示例已就绪：${title}`);
}
console.log(`工作空间：${manifest.workspaceName}；已有内容不会被重复运行覆盖。`);
