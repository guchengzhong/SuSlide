import { chartSchema, defaultChartOptions, defaultStyle, makeElement, type ChartOptions, type ChartSeries, type ElementInput, type Geometry, type RunStyle } from '@mappt/document';

import { xmlElements, xmlChildren as children, xmlChild as child, xmlDescendant as descendant } from './officeXml.ts';

/** Cached chart values are sufficient; never follow workbook links in clipboard data. */
export function officeChart(doc:Document,id:string,name:string,geometry:Geometry,freshId:()=>string,color:(node:globalThis.Element|undefined,fallback:string)=>string,pageScale=1,font?:(node:globalThis.Element|undefined,text?:string)=>RunStyle):ElementInput|null {
  const plot=descendant(doc,'plotArea');if(!plot)return null;
  const types=xmlElements(plot).filter(n=>n.localName.endsWith('Chart'));
  const kindOf=(chart:globalThis.Element):Exclude<ChartOptions['kind'],'combo'>|undefined=>chart.localName==='barChart'?(child(chart,'barDir')?.getAttribute('val')==='bar'?'horizontalBar':child(chart,'barDir')?.getAttribute('val')==='col'?'bar':undefined):({lineChart:'line',pieChart:'pie'} as const)[chart.localName as 'lineChart'|'pieChart'];
  const kinds=types.map(kindOf),combined=types.length===2&&kinds.includes('bar')&&kinds.includes('line');
  if(!combined&&types.length!==1)return null;
  if(combined){const declared=new Set(xmlElements(plot).filter(n=>['catAx','valAx'].includes(n.localName)).map(n=>child(n,'axId')?.getAttribute('val'))),axes=types.map(t=>children(t,'axId').map(n=>n.getAttribute('val')).filter(id=>declared.has(id)).sort());if(axes.some(ids=>ids.length!==2||new Set(ids).size!==2)||JSON.stringify(axes[0])!==JSON.stringify(axes[1])||children(plot,'catAx').length!==1||children(plot,'valAx').length!==1)return null;}
  const chart=types[0],kind:ChartOptions['kind']|undefined=combined?'combo':kinds[0];
  if(!kind)return null;
  if(geometry.width<240||geometry.height<(kind==='horizontalBar'?80:180)||Math.abs(geometry.rotation)>.001)return null;
  if(types.some(t=>child(t,'grouping')&&!['clustered','standard'].includes(child(t,'grouping')!.getAttribute('val')??'')))return null;
  const series=types.flatMap(t=>children(t,'ser'));if(!series.length)return null;
  const values=(node:globalThis.Element|undefined):string[]|null=>{
    const cache=descendant(node,'strCache')??descendant(node,'numCache')??descendant(node,'multiLvlStrCache')??child(node,'strLit')??child(node,'numLit');if(!cache)return null;
    const levels=children(cache,'lvl');if(cache.localName==='multiLvlStrCache'&&levels.length!==1)return null;
    const count=Number(child(cache,'ptCount')?.getAttribute('val')),points=children(levels[0]??cache,'pt');
    if(!Number.isInteger(count)||count<1||count>50||points.length!==count)return null;
    const result=Array<string>(count);
    for(const p of points){const i=Number(p.getAttribute('idx'));if(!Number.isInteger(i)||i<0||i>=count||result[i]!==undefined)return null;result[i]=child(p,'v')?.textContent??'';}
    return result.every(v=>v!==undefined)?result:null;
  };
  const categories=values(child(series[0],'cat'));if(!categories)return null;
  const palette=defaultChartOptions.colors.map((fallback,i)=>{const fill=doc.createElementNS('http://schemas.openxmlformats.org/drawingml/2006/main','a:solidFill'),scheme=doc.createElementNS(fill.namespaceURI,'a:schemeClr');scheme.setAttribute('val',`accent${i+1}`);fill.appendChild(scheme);return color(fill,fallback);});
  const data:ChartSeries[]=[];
  for(const [index,s] of series.entries()){
    const group=s.parentNode as globalThis.Element,plotKind=kindOf(group),symbol=child(child(s,'marker'),'symbol')?.getAttribute('val');
    if(plotKind==='line'&&(symbol&&!['none','circle','auto'].includes(symbol)||['1','true'].includes(child(s,'smooth')?.getAttribute('val')??child(group,'smooth')?.getAttribute('val')??'')))return null;
    const markers=plotKind==='line'?(symbol?symbol!=='none':!['0','false'].includes(child(group,'marker')?.getAttribute('val')??'')):undefined;
    const category=values(child(s,'cat')),numbers=values(child(s,'val'));
    if(!numbers||!category||JSON.stringify(category)!==JSON.stringify(categories)||numbers.some(v=>!v.trim()||!Number.isFinite(Number(v))))return null;
    if(descendant(s,'errBars')||descendant(s,'trendline'))return null;
    const seriesColor=color(plotKind==='line'?child(child(child(s,'spPr'),'ln'),'solidFill'):child(child(s,'spPr'),'solidFill'),palette[index%palette.length]);
    const pointColors:(string|null)[]=Array(categories.length).fill(null),seen=new Set<number>();
    for(const point of children(s,'dPt')){
      const raw=child(point,'idx')?.getAttribute('val'),i=Number(raw),marker=child(point,'marker'),props=child(point,'spPr')??child(marker,'spPr'),fill=child(props,'solidFill');
      if(raw==null||!Number.isInteger(i)||i<0||i>=categories.length||seen.has(i))return null;seen.add(i);
      // Keep only plain point fills editable; exploded pies and marker/effect changes
      // still require Office's preview rather than silently losing their appearance.
      if(xmlElements(point).some(n=>!['idx','spPr','marker','invertIfNegative','bubble3D'].includes(n.localName))||marker&&(plotKind!=='line'||xmlElements(marker).some(n=>n.localName!=='spPr'))||['invertIfNegative','bubble3D'].some(n=>['1','true'].includes(child(point,n)?.getAttribute('val')??'')))return null;
      if(props&&xmlElements(props).some(n=>n.localName!=='solidFill'&&!(n.localName==='ln'&&child(n,'noFill'))))return null;
      if(fill)pointColors[i]=color(fill,kind==='pie'?palette[i%palette.length]:seriesColor);
    }
    data.push({id:freshId(),name:descendant(child(s,'tx'),'v')?.textContent||child(child(s,'tx'),'v')?.textContent||`系列 ${index+1}`,values:numbers.map(Number),color:seriesColor,...(pointColors.some(Boolean)?{pointColors}:{}),...(combined?{plotKind:plotKind as 'bar'|'line'}:{}),...(markers!==undefined?{markers}:{})});
  }
  const titleText=(title:globalThis.Element|undefined)=>Array.from(title?.getElementsByTagNameNS('*','t')??[]).map(t=>t.textContent).join('');
  const title=titleText(child(child(doc.documentElement,'chart'),'title'));
  const catAxis=child(plot,'catAx'),valueAxis=child(plot,'valAx'),scaling=child(valueAxis,'scaling'),axisLimit=(name:string)=>{const value=child(scaling,name)?.getAttribute('val');return value==null?undefined:Number(value);};
  // Logarithmic/reversed numeric axes and varying implicit point palettes need their
  // own renderer; cached data alone cannot faithfully reconstruct those charts.
  if(descendant(valueAxis,'logBase')||descendant(valueAxis,'orientation')?.getAttribute('val')==='maxMin'||kind!=='pie'&&types.some(t=>['1','true'].includes(child(t,'varyColors')?.getAttribute('val')??'')))return null;
  const labels=series.map(s=>['1','true'].includes(child(child(s,'dLbls'),kind==='pie'?'showPercent':'showVal')?.getAttribute('val')??child(child(s.parentNode,'dLbls'),kind==='pie'?'showPercent':'showVal')?.getAttribute('val')??''));
  if(labels.some(value=>value!==labels[0]))return null;
  const format=(labels[0]?descendant(child(series[0],'dLbls'),'numFmt')?.getAttribute('formatCode')??child(child(chart,'dLbls'),'numFmt')?.getAttribute('formatCode'):undefined)??child(valueAxis,'numFmt')?.getAttribute('formatCode')??undefined,gap=child(types.find(t=>kindOf(t)==='bar'||kindOf(t)==='horizontalBar'),'gapWidth')?.getAttribute('val'),major=child(valueAxis,'majorUnit')?.getAttribute('val');
  const textProps=(owner:globalThis.Element|undefined)=>descendant(child(owner,'txPr'),'defRPr')??descendant(child(owner,'txPr'),'endParaRPr');
  const size=(owner:globalThis.Element|undefined)=>{const value=textProps(owner)?.getAttribute('sz');return value==null?undefined:Number(value)/100*pageScale;};
  const labelSizes=series.map(s=>size(child(s,'dLbls'))??size(child(s.parentNode,'dLbls'))),labelSize=labelSizes.find(value=>value!==undefined);
  const base=font?.(textProps(doc.documentElement))??{};
  if(labels[0]&&labelSizes.some(value=>(value??base.fontSizePt??12*pageScale)!==(labelSize??base.fontSizePt??12*pageScale)))return null;
  const axisTitleStyle=(axis:globalThis.Element|undefined)=>{const title=child(axis,'title');if(!title)return undefined;return {...font?.(descendant(title,'defRPr'),titleText(title)),...font?.(descendant(title,'rPr'),titleText(title))};};
  const parsed=chartSchema.safeParse({categories,series:data,options:{...structuredClone(defaultChartOptions),colors:palette,kind,title,legend:Boolean(descendant(doc,'legend')),labels:labels[0],grid:Boolean(descendant(plot,'majorGridlines')),themeColors:false,reverseCategories:descendant(catAxis,'orientation')?.getAttribute('val')==='maxMin',showValueAxis:!['1','true'].includes(child(valueAxis,'delete')?.getAttribute('val')??''),valueMin:axisLimit('min'),valueMax:axisLimit('max'),valueStep:major==null?undefined:Number(major),valueFormat:format,gapWidth:gap==null?undefined:Number(gap),categoryColor:font?.(textProps(catAxis)).color,valueColor:font?.(textProps(valueAxis)).color,categoryFontSizePt:size(catAxis),valueFontSizePt:size(valueAxis),dataLabelFontSizePt:labelSize,categoryTitle:titleText(child(catAxis,'title'))||undefined,valueTitle:titleText(child(valueAxis,'title'))||undefined,categoryTitleStyle:axisTitleStyle(catAxis),valueTitleStyle:axisTitleStyle(valueAxis)}});
  if(!parsed.success)return null;
  return makeElement({id,name,type:'chart',geometry,chart:parsed.data,style:{...defaultStyle,fontFamily:'Arial',fontSizePt:12*pageScale,fill:'#FFFFFF',color:'#000000',...base}});
}
