"""Actual WPS editable table, safe row sizing, group, glue and save/reopen acceptance."""
from pathlib import Path
import base64
import json
import shutil
import subprocess
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent
out = root / '.local/native-tables'; out.mkdir(parents=True, exist_ok=True)
generator = r'''
import {writeFileSync} from 'node:fs';import {applyBatch,createTable,dependenciesFor,makeElement,newDeck,resolvedSlide} from '@suslide/document';import {exportPptx} from './packages/pptx/src/index.ts';
let id=0;const table=()=>{const t=createTable(`table_${++id}`,3,3,()=>`part_${++id}`,[['项目','数量','备注'],['A','001','含有\n换行'],['B','20','原生表格']]);t.geometry={x:160,y:190,width:900,height:180,rotation:0};t.table.rows[1].cells[1].style={fill:'#FFF0CC',color:'#C5532F',bold:true,align:'center',valign:'bottom'};return t;};
const first=table(),grouped=table(),box=makeElement({id:'group_box',type:'rect',geometry:{x:1100,y:190,width:80,height:180,rotation:0}}),line=makeElement({id:'table_line',type:'line',connector:{start:{objectId:first.id,anchor:'right'},end:{x:1200,y:280},endArrow:true}});
const base=newDeck('native_tables','Native table acceptance','direct'),ops=[{type:'addElement',slideId:'direct',element:first},{type:'addElement',slideId:'direct',element:line},{type:'addSlide',slideId:'grouped',name:'Grouped table',elements:[grouped,box]},{type:'groupElements',slideId:'grouped',groupId:'table_group',name:'Editable table group',objectIds:[grouped.id,box.id]}];
const deck=applyBatch(base,{idempotencyKey:'tables',readSet:dependenciesFor(base,ops),ops}).deck,g=resolvedSlide(deck.slides[0]).elements[0].geometry;
writeFileSync('.local/native-tables/source.pptx',await exportPptx(deck,new Map()));writeFileSync('.local/native-tables/expected.json',JSON.stringify({first:first.id,grouped:grouped.id,geometry:g}));
'''
r = subprocess.run(['node','--import','tsx','--input-type=module','--eval',generator],cwd=root,capture_output=True,text=True,timeout=30); assert r.returncode == 0, r.stderr
expected = json.loads((out/'expected.json').read_text())
source = subprocess.check_output(['wslpath','-w',str(out/'source.pptx')],text=True).strip()
ps = r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Alerts=$null
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-native-tables-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null
$Input=Join-Path $Dir 'source.pptx';$Saved=Join-Path $Dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$Input,$true)
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1;$P=$App.Presentations.Open($Input,0,0,0)
$S=$P.Slides.Item(1);$T=$S.Shapes.Item('__FIRST__');$Line=$S.Shapes.Item('table_line')
if($T.HasTable -ne -1 -or $T.Table.Rows.Count -ne 3 -or $T.Table.Columns.Count -ne 3){throw 'Not a native 3 by 3 table'}
if($T.Table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '001'){throw 'Leading zeros changed'}
if(($T.Table.Cell(2,3).Shape.TextFrame.TextRange.Text -replace "`r","`n") -ne "含有`n换行"){throw 'Cell line break changed'}
if([math]::Abs([double]$T.Height-__HEIGHT__) -gt .5 -or [math]::Abs([double]$T.Width-675) -gt .1){throw ('Native table dimensions changed: '+$T.Width+' x '+$T.Height)}
if(-not $Line.ConnectorFormat.BeginConnected){throw 'Native table connector not glued'}
$Rows=@();for($i=1;$i -le 3;$i++){$Rows += [double]$T.Table.Rows.Item($i).Height}
$S.Export((Join-Path $Dir 'baseline.png'),'PNG',1280,720)
$T.Table.Cell(3,3).Shape.TextFrame.TextRange.Text='Edited in WPS';$T.Left=[double]$T.Left+30;$T.Top=[double]$T.Top+15;$T.Width=720
if($Line.ConnectorFormat.BeginConnectedShape.Name -ne '__FIRST__'){throw 'Moving native table broke glue'}
$S.Export((Join-Path $Dir 'moved.png'),'PNG',1280,720)
$Group=$P.Slides.Item(2).Shapes.Item('table_group');$Child=$Group.GroupItems.Item('__GROUPED__')
if($Group.Type -ne 6 -or $Child.HasTable -ne -1){throw 'Identity group lost native table'}
$Child.Table.Cell(3,3).Shape.TextFrame.TextRange.Text='Grouped edit';$Group.Left=[double]$Group.Left-30
$P.Slides.Item(2).Export((Join-Path $Dir 'grouped.png'),'PNG',1280,720)
$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0)
$S=$P.Slides.Item(1);$T=$S.Shapes.Item('__FIRST__');$Line=$S.Shapes.Item('table_line')
if($T.HasTable -ne -1 -or $T.Table.Cell(3,3).Shape.TextFrame.TextRange.Text -ne 'Edited in WPS' -or [math]::Abs([double]$T.Left-150) -gt .1 -or [math]::Abs([double]$T.Width-720) -gt .1){throw 'Native table edits lost on reopen'}
if(-not $Line.ConnectorFormat.BeginConnected -or $Line.ConnectorFormat.BeginConnectedShape.Name -ne '__FIRST__'){throw 'Native glue lost on reopen'}
$Child=$P.Slides.Item(2).Shapes.Item('table_group').GroupItems.Item('__GROUPED__');if($Child.HasTable -ne -1 -or $Child.Table.Cell(3,3).Shape.TextFrame.TextRange.Text -ne 'Grouped edit'){throw 'Grouped native cell edit lost on reopen'}
$S.Export((Join-Path $Dir 'reopened.png'),'PNG',1280,720);$P.Slides.Item(2).Export((Join-Path $Dir 'grouped-reopened.png'),'PNG',1280,720)
$Height=[double]$T.Height;$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';directory=$Dir;version=[string]$App.Version;rowHeights=$Rows;height=$Height} -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message} -Compress}
finally{if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__SOURCE__',source.replace("'","''")).replace('__FIRST__',expected['first']).replace('__GROUPED__',expected['grouped']).replace('__HEIGHT__',str(expected['geometry']['height']*.75))
(out/'check.ps1').write_text(ps); print('Opening owned native table fixture in WPS…',flush=True)
r = subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-EncodedCommand',base64.b64encode(ps.encode('utf-16-le')).decode()],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=90); assert r.returncode == 0, r.stderr
result = json.loads(r.stdout.strip()); (out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
if result.get('directory'):
    src = Path(subprocess.check_output(['wslpath','-u',result['directory']],text=True).strip())
    for name in ['baseline.png','moved.png','grouped.png','reopened.png','grouped-reopened.png','edited.pptx']:
        if (src/name).exists(): shutil.copy2(src/name,out/name)
print(json.dumps(result,ensure_ascii=False),flush=True); assert result['status'] == 'passed', result
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell')); browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch(); p=browser.new_page()
    for name,dx,dy,scale in [('baseline.png',0,0,1),('moved.png',40,20,960/900),('reopened.png',40,20,960/900),('grouped.png',-40,0,1),('grouped-reopened.png',-40,0,1)]:
        points=[[int(160+dx+20),200+dy],[int(160+dx+320*scale),260+dy],[int(160+dx+20),int(190+dy+expected['geometry']['height']-10)]]
        actual=p.evaluate('''({data,points})=>new Promise(resolve=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);resolve(points.map(([a,b])=>[...x.getImageData(a,b,1,1).data]));};i.src='data:image/png;base64,'+data;})''',{'data':base64.b64encode((out/name).read_bytes()).decode(),'points':points})
        colors=[[83,111,231],[255,240,204],[231,238,255]]
        assert all(all(abs(a[i]-b[i])<=3 for i in range(3)) for a,b in zip(actual,colors)),(name,actual,points)
        ink=p.evaluate('''data=>new Promise(resolve=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);const d=x.getImageData(0,0,c.width,c.height).data;let n=0;for(let a=0;a<d.length;a+=4)if(d[a]<60&&d[a+1]<80&&d[a+2]<100)n++;resolve(n);};i.src='data:image/png;base64,'+data;})''',base64.b64encode((out/name).read_bytes()).decode())
        assert ink > 400,(name,'Native text missing',ink)
    browser.close()
result['pixels']='Header, styled cell, banded row and visible native text verified before and after native edits/save, including identity group'
(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n'); print('PASS: WPS native table sizing, data/styles, movement/resize, group editing, glue and reopen',flush=True)
