import { createChart, defaultStyle, makeElement, type Deck, type ElementInput, type Operation, type QualityProfile } from '@suslide/document';
export const qualityScenarios: {id:string;name:string;profile:QualityProfile}[]=[{id:'business',name:'商务汇报质量',profile:'business'},{id:'academic',name:'学术介绍质量',profile:'academic'},{id:'data',name:'数据报告质量',profile:'general'}];
export function qualityScenarioOperations(deck:Deck,id:string):Operation[]{
  let sequence=0;
  const text=(name:string,value:string,x:number,y:number,width:number,height:number,size:number,color='#17213B')=>makeElement({id:`${deck.id}_text_${sequence++}`,type:'text',name,text:value,geometry:{x,y,width,height,rotation:0},style:{...defaultStyle,fontSizePt:size,color}});
  let elements:ElementInput[];
  if(id==='business')elements=[text('标题','项目进展与下一步计划',100,70,1000,100,16,'#DDDDDD'),text('正文','已完成 12 个项目\n当前完成率 82%\n下一阶段继续验证实施效果',100,280,1000,20,24)];
  else if(id==='academic')elements=[text('标题','研究方法与实验结果',90,70,1050,90,34),...[['研究问题','样本量 120'],['实验设计','对照组与实验组'],['研究发现','观察数据保持原样']].map(([name,value],i)=>text(name,value,[80,380,850][i],[300,306,300][i],210,100,14))];
  else{const chart=createChart(`${deck.id}_chart`,'bar',()=>`${deck.id}_series`);chart.chart!.options.title='季度样本统计';chart.chart!.options.categoryFontSizePt=10;chart.chart!.options.valueMin=20;elements=[text('标题','样本数据与类别比较',90,50,1050,90,34),chart]}
  return elements.map(element=>({type:'addElement',slideId:deck.slides[0].id,element}));
}
