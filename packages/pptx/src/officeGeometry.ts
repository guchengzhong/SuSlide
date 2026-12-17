import type { PathCommand, VectorPath } from '@suslide/document';

import { xmlElements, xmlChildren as children, xmlChild as child } from './officeXml.ts';
const point = (type: 'M' | 'L', x: number, y: number): PathCommand => ({ type, x, y });
const polygon = (points: number[][], fill = true): VectorPath => [{ fill, stroke: true,
  commands: [...points.map(([x, y], i) => point(i ? 'L' : 'M', x, y)), ...(fill ? [{ type: 'Z' as const }] : [])] }];

/** Convert the bounded, numeric DrawingML paths used by Office clipboard drawings. */
export function officePaths(props:globalThis.Element|undefined,width:number,height:number):VectorPath|null {
  const custom=child(props,'custGeom');
  if(custom){
    if(children(child(custom,'gdLst'),'gd').length)return null;
    const paths:VectorPath=[];
    for(const path of children(child(custom,'pathLst'),'path')){
      if(!['norm','none'].includes(path.getAttribute('fill')??'norm'))return null;
      const w=Number(path.getAttribute('w')??width*9525),h=Number(path.getAttribute('h')??height*9525);
      if(!(w>0&&h>0))return null;
      const commands:PathCommand[]=[];
      for(const command of xmlElements(path)){
        const points=children(command,'pt').map(p=>({x:Number(p.getAttribute('x'))/w,y:Number(p.getAttribute('y'))/h}));
        if(points.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)))return null;
        if(command.localName==='close')commands.push({type:'Z'});
        else if(['moveTo','lnTo'].includes(command.localName)&&points.length===1)commands.push({type:command.localName==='moveTo'?'M':'L',...points[0]});
        else if(command.localName==='cubicBezTo'&&points.length===3)commands.push({type:'C',x1:points[0].x,y1:points[0].y,x2:points[1].x,y2:points[1].y,...points[2]});
        else if(command.localName==='quadBezTo'&&points.length===2)commands.push({type:'Q',x1:points[0].x,y1:points[0].y,...points[1]});
        else return null;
      }
      if(!commands.length||commands[0].type!=='M')return null;
      paths.push({commands,fill:path.getAttribute('fill')!=='none',stroke:!['0','false'].includes(path.getAttribute('stroke')??'')});
    }
    return paths.length?paths:null;
  }
  const geom=child(props,'prstGeom'),preset=geom?.getAttribute('prst');
  const adjustments=new Map(children(child(geom,'avLst'),'gd').map(g=>[g.getAttribute('name'),Number((g.getAttribute('fmla')??'').replace(/^val\s+/,''))]));
  const adj=(name:string,fallback:number,min=0,max=100000)=>Math.max(min,Math.min(max,adjustments.get(name)??fallback))/100000;
  if(preset==='rtTriangle')return polygon([[0,0],[1,1],[0,1]]);
  if(preset==='triangle')return polygon([[.5,0],[1,1],[0,1]]);
  if(preset==='rect')return polygon([[0,0],[1,0],[1,1],[0,1]]);
  if(preset==='rightArrow'||preset==='leftArrow'){
    const y=(1-adj('adj1',50000))/2,head=Math.min(1,Math.min(width,height)*adj('adj2',50000,0,100000*width/Math.min(width,height))/width);
    const points=[[0,y],[1-head,y],[1-head,0],[1,.5],[1-head,1],[1-head,1-y],[0,1-y]];
    return polygon(preset==='leftArrow'?points.map(([x,y])=>[1-x,y]):points);
  }
  if(preset==='bentUpArrow'){
    const ss=Math.min(width,height),t=ss*adj('adj1',25000),head=ss*adj('adj2',25000,0,50000),tip=ss*adj('adj3',25000),center=width-head;
    return polygon([[0,height-t],[center-t/2,height-t],[center-t/2,tip],[width-2*head,tip],[center,0],[width,tip],[center+t/2,tip],[center+t/2,height],[0,height]].map(([x,y])=>[x/width,y/height]));
  }
  if(preset==='bentConnector2')return polygon([[0,0],[1,0],[1,1]],false);
  if(preset==='bentConnector3')return polygon([[0,0],[adj('adj1',50000),0],[adj('adj1',50000),1],[1,1]],false);
  if(preset==='arc'){
    const start=(adjustments.get('adj1')??16200000)/60000*Math.PI/180,end=(adjustments.get('adj2')??0)/60000*Math.PI/180;
    let span=(end-start)%(2*Math.PI);if(span<=0)span+=2*Math.PI;
    const count=Math.ceil(span/(Math.PI/2)),delta=span/count,commands:PathCommand[]=[point('M',.5+.5*Math.cos(start),.5+.5*Math.sin(start))];
    for(let i=0;i<count;i++){
      const a=start+i*delta,b=a+delta,k=4/3*Math.tan(delta/4);
      commands.push({type:'C',x1:.5+.5*(Math.cos(a)-k*Math.sin(a)),y1:.5+.5*(Math.sin(a)+k*Math.cos(a)),x2:.5+.5*(Math.cos(b)+k*Math.sin(b)),y2:.5+.5*(Math.sin(b)-k*Math.cos(b)),x:.5+.5*Math.cos(b),y:.5+.5*Math.sin(b)});
    }
    return [{commands,fill:false,stroke:true}];
  }
  return null;
}

/** Preserve arrowheads on numeric open curves as part of the editable vector outline. */
export function officeCurveArrows(paths:VectorPath,line:globalThis.Element|undefined,width:number,height:number,scale=1):VectorPath|null {
  const head=child(line,'headEnd'),tail=child(line,'tailEnd');
  if(![head,tail].some(n=>n&&n.getAttribute('type')!=='none'))return paths;
  if(paths.length!==1||width<=0||height<=0)return null;
  const commands=paths[0].commands,first=commands[0],second=commands[1],last=commands.at(-1),previous=commands.at(-2);
  if(first?.type!=='M'||!second||!last||last.type==='Z'||!previous||previous.type==='Z')return null;
  const tangent=(c:PathCommand,atEnd:boolean)=>c.type==='C'?{x:atEnd?c.x2:c.x1,y:atEnd?c.y2:c.y1}:c.type==='Q'?{x:c.x1,y:c.y1}:c.type!=='Z'?{x:c.x,y:c.y}:null;
  const result:VectorPath=[{...paths[0],fill:false}],stroke=Number(line?.getAttribute('w')??12700)/9525/scale;
  for(const [node,end] of [[head,false],[tail,true]] as const){
    const type=node?.getAttribute('type');if(!type||type==='none')continue;if(!['triangle','arrow'].includes(type))return null;
    const tip=end?last:first,control=end?(last.type==='L'?previous:tangent(last,true)):tangent(second,false);
    if(!control)return null;
    const tx=tip.x*width,ty=tip.y*height,dx=tx-control.x*width,dy=ty-control.y*height,length=Math.hypot(dx,dy);if(length<1e-8)return null;
    const unitX=dx/length,unitY=dy/length,size=Math.max(2/scale,stroke*3),half=size/2;
    const points=[[tx-unitX*size-unitY*half,ty-unitY*size+unitX*half],[tx,ty],[tx-unitX*size+unitY*half,ty-unitY*size-unitX*half]].map(([x,y])=>[x/width,y/height]);
    const arrow=polygon(points,type==='triangle')[0];arrow.stroke=type==='arrow';result.push(arrow);
  }
  return result;
}
