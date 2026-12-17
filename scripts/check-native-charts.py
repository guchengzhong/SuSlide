"""Actual WPS native charts, embedded data, editable series, group/glue and save/reopen."""
from pathlib import Path
import base64
import json
import shutil
import subprocess
import io
import zipfile
import xml.etree.ElementTree as ET
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parent.parent
out=root/'.local/native-charts';out.mkdir(parents=True,exist_ok=True)
js=r'''
import {writeFileSync} from 'node:fs';import {applyBatch,createChart,dependenciesFor,makeElement,newDeck} from '@suslide/document';import {exportPptx} from './packages/pptx/src/index.ts';
let n=0;const base=newDeck('native_charts','Native chart acceptance','bar'),ops=[];
for(const kind of ['bar','line','pie']){const e=createChart(`${kind}_chart`,kind,()=>`series_${++n}`);e.chart.categories=['一月','二月','三月'];e.chart.series[0].name='收入';e.chart.series[0].values=kind==='pie'?[20,30,50]:[120,-30,90];e.chart.options.labels=true;if(kind!=='bar')ops.push({type:'addSlide',slideId:kind,name:kind});ops.push({type:'addElement',slideId:kind,element:e});if(kind==='bar'){ops.push({type:'addElement',slideId:kind,element:makeElement({id:'glued_line',type:'line',connector:{start:{objectId:e.id,anchor:'right'},end:{x:1200,y:400},endArrow:true}})});}}
const group=createChart('group_chart','bar',()=>`series_${++n}`),box=makeElement({id:'group_box',type:'rect',geometry:{x:1120,y:200,width:80,height:100,rotation:0}});ops.push({type:'addSlide',slideId:'grouped',name:'Grouped chart',elements:[group,box]},{type:'groupElements',slideId:'grouped',groupId:'chart_group',name:'Chart group',objectIds:[group.id,box.id]});
const deck=applyBatch(base,{idempotencyKey:'native_charts',readSet:dependenciesFor(base,ops),ops}).deck;writeFileSync('.local/native-charts/source.pptx',await exportPptx(deck,new Map()));
'''
r=subprocess.run(['node','--import','tsx','--input-type=module','--eval',js],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr
source=subprocess.check_output(['wslpath','-w',str(out/'source.pptx')],text=True).strip()
ps=r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Alerts=$null;$Workbook=$null
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-native-charts-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null
$Input=Join-Path $Dir 'source.pptx';$Saved=Join-Path $Dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$Input,$true)
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1;$P=$App.Presentations.Open($Input,0,0,0);$Types=@();$Values=@()
for($i=1;$i -le 3;$i++){$Kind=@('bar','line','pie')[$i-1];$S=$P.Slides.Item($i);$T=$S.Shapes.Item($Kind+'_chart');if($T.HasChart -ne -1){throw ('Not native chart: '+$Kind)};$Chart=$T.Chart;$Types += [int]$Chart.ChartType;$Series=$Chart.SeriesCollection(1);$Values += ,@($Series.Values);$S.Export((Join-Path $Dir ($Kind+'.png')),'PNG',1280,720);$Chart.ChartData.Activate();$Workbook=$Chart.ChartData.Workbook;$Sheet=$Workbook.Worksheets.Item(1);$Sheet.Range('B1').Value2='Edited in WPS';$Sheet.Range('B2').Value2=15;$Sheet.Range('B3').Value2=35;$Sheet.Range('B4').Value2=70;$Workbook.Close($true);$Workbook=$null;$T.Left=[double]$T.Left+15;$T.Width=[double]$T.Width-30}
$Line=$P.Slides.Item(1).Shapes.Item('glued_line');if(-not $Line.ConnectorFormat.BeginConnected){throw 'Chart glue missing'}
$Group=$P.Slides.Item(4).Shapes.Item('chart_group');$Child=$Group.GroupItems.Item('group_chart');if($Child.HasChart -ne -1){throw 'Native group lost chart'};$Child.Chart.ChartData.Activate();$Workbook=$Child.Chart.ChartData.Workbook;$Workbook.Worksheets.Item(1).Range('B1').Value2='Grouped edit';$Workbook.Worksheets.Item(1).Range('B2').Value2=99;$Workbook.Close($true);$Workbook=$null;$Group.Left=[double]$Group.Left-15;$P.Slides.Item(4).Export((Join-Path $Dir 'grouped.png'),'PNG',1280,720)
$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0)
for($i=1;$i -le 3;$i++){$Kind=@('bar','line','pie')[$i-1];$T=$P.Slides.Item($i).Shapes.Item($Kind+'_chart');$Series=$T.Chart.SeriesCollection(1);if($T.HasChart -ne -1 -or [math]::Abs([double]$T.Left-150) -gt .1){throw 'Chart edits lost on reopen'};$V=@($Series.Values);if($V.Count -ne 3 -or [double]$V[2] -ne 70){throw 'Native series data lost on reopen'};$P.Slides.Item($i).Export((Join-Path $Dir ($Kind+'-reopened.png')),'PNG',1280,720)}
$GroupValues=@($P.Slides.Item(4).Shapes.Item('chart_group').GroupItems.Item('group_chart').Chart.SeriesCollection(1).Values);if($GroupValues.Count -ne 4 -or [double]$GroupValues[0] -ne 99){throw 'Grouped data edit lost'}
if(-not $P.Slides.Item(1).Shapes.Item('glued_line').ConnectorFormat.BeginConnected){throw 'Chart glue lost on reopen'}
$P.Close();$P=$null;ConvertTo-Json -Depth 6 -InputObject @{status='passed';directory=$Dir;version=[string]$App.Version;chartTypes=$Types;originalValues=$Values} -Compress
}catch{ConvertTo-Json -Depth 6 -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message;seriesName=[string]$Series.Name;seriesValues=@($Series.Values);chartType=[string]$Chart.ChartType} -Compress}
finally{if($Workbook){try{$Workbook.Close($true)}catch{}};if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__SOURCE__',source.replace("'","''"))
(out/'check.ps1').write_text(ps);print('Opening owned chart fixture in WPS…',flush=True)
r=subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-EncodedCommand',base64.b64encode(ps.encode('utf-16-le')).decode()],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=90);assert r.returncode==0,r.stderr
result=json.loads(r.stdout.strip());(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
if result.get('directory'):
    src=Path(subprocess.check_output(['wslpath','-u',result['directory']],text=True).strip())
    for name in ['bar.png','line.png','pie.png','grouped.png','bar-reopened.png','line-reopened.png','pie-reopened.png','edited.pptx']:
        if (src/name).exists():shutil.copy2(src/name,out/name)
print(json.dumps(result,ensure_ascii=False),flush=True);assert result['status']=='passed',result
with zipfile.ZipFile(out/'edited.pptx') as package:
    ns={'c':'http://schemas.openxmlformats.org/drawingml/2006/chart','s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
    for i in range(1,5):
        xml=ET.fromstring(package.read(f'ppt/charts/chart{i}.xml'));name='Edited in WPS' if i<=3 else 'Grouped edit'
        assert name in ''.join(xml.itertext()),('Native series name did not persist',i)
    books=[name for name in package.namelist() if name.startswith('ppt/embeddings/') and name.endswith('.xlsx')];assert len(books)==4
    for name in books:
        with zipfile.ZipFile(io.BytesIO(package.read(name))) as book:
            sheet=ET.fromstring(book.read('xl/worksheets/sheet1.xml'));cell=sheet.find(".//s:c[@r='B2']/s:v",ns);assert cell is not None and float(cell.text) in (15,99),(name,'Embedded edited cell lost')
result['seriesNames']='Series.Name getter is empty in WPS COM; edited series names verified in saved chart XML, numeric edits verified in cache and embedded XLSX'
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch();p=browser.new_page()
    for name in ['bar.png','line.png','pie.png','grouped.png','bar-reopened.png','line-reopened.png','pie-reopened.png']:
        counts=p.evaluate('''data=>new Promise(resolve=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);const d=x.getImageData(0,0,c.width,c.height).data;let blue=0,ink=0;for(let j=0;j<d.length;j+=4){if(Math.abs(d[j]-83)<5&&Math.abs(d[j+1]-111)<5&&Math.abs(d[j+2]-231)<5)blue++;if(d[j]<70&&d[j+1]<80&&d[j+2]<110)ink++;}resolve({blue,ink});};i.src='data:image/png;base64,'+data;})''',base64.b64encode((out/name).read_bytes()).decode())
        assert counts['blue']>100 and counts['ink']>100,(name,counts)
    browser.close()
result['pixels']='Native bars, lines, pie sectors, labels and group visible before/after save'
(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n');print('PASS: WPS native charts, data edits, group, glue and reopen',flush=True)
