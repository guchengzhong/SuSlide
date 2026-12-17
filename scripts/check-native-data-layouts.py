"""Native data placeholders with chart/table data and editable WPS save/reopen."""
from pathlib import Path
import base64
import json
import shutil
import subprocess
import zipfile
root=Path(__file__).resolve().parent.parent
out=root/'.local/native-data-layouts';out.mkdir(parents=True,exist_ok=True)
js=r'''
import {writeFileSync} from 'node:fs';import {applyBatch,createTable,dependenciesFor,layoutAdditions,newDeck} from '@suslide/document';import {exportPptx} from './packages/pptx/src/index.ts';
let n=0;const base=newDeck('native_data_layouts','Native data layouts','chart'),ops=[];
for(const name of ['chart','table']){const layout={type:'data',slots:{title:`${name}_title`,body:`${name}_body`,data:`${name}_data`}};if(name==='table')ops.push({type:'addSlide',slideId:name,name},{type:'addElement',slideId:name,element:createTable('table_data',3,2,()=>`table_part_${++n}`,[['项目','数量'],['A','001'],['B','20']])});else ops.push(...layoutAdditions({id:name,elements:[]},layout,()=>`series_${++n}`));ops.push({type:'applyLayout',slideId:name,layout},{type:'setText',slideId:name,objectId:`${name}_title`,text:name==='chart'?'季度业务汇报':'业务数据明细'},{type:'setText',slideId:name,objectId:`${name}_body`,text:'原生数据元素\n可编辑导出'});}
const deck=applyBatch(base,{idempotencyKey:'native_data_layouts',readSet:dependenciesFor(base,ops),ops}).deck;writeFileSync('.local/native-data-layouts/source.pptx',await exportPptx(deck,new Map()));
'''
r=subprocess.run(['node','--import','tsx','--input-type=module','--eval',js],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr
with zipfile.ZipFile(out/'source.pptx') as z:
    assert '<p:ph type="chart" idx="5"/>' in z.read('ppt/slides/slide1.xml').decode()
    assert '<p:ph type="tbl" idx="5"/>' in z.read('ppt/slides/slide2.xml').decode()
source=subprocess.check_output(['wslpath','-w',str(out/'source.pptx')],text=True).strip()
ps=r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Workbook=$null;$Alerts=$null
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-native-data-layouts-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null;$Input=Join-Path $Dir 'source.pptx';$Saved=Join-Path $Dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$Input,$true)
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1;$P=$App.Presentations.Open($Input,0,0,0);$Counts=@();$Types=@()
for($i=1;$i -le 2;$i++){$S=$P.Slides.Item($i);$Counts += [int]$S.Shapes.Placeholders.Count;if($S.Shapes.Placeholders.Count -ne 3 -or $S.CustomLayout.Name -ne 'SuSlide_data'){throw 'Missing native data layout/placeholders'};$Name=@('chart','table')[$i-1];$Data=$S.Shapes.Item($Name+'_data');$Types += [int]$Data.PlaceholderFormat.Type;if([math]::Abs([double]$Data.Left-300) -gt .1 -or [math]::Abs([double]$Data.Width-588.75) -gt .1){throw 'Native data placeholder geometry changed'};$S.Export((Join-Path $Dir ($Name+'.png')),'PNG',1280,720)}
$Chart=$P.Slides.Item(1).Shapes.Item('chart_data');if($Chart.HasChart -ne -1){throw 'Data placeholder is not native chart'};$Chart.Chart.ChartData.Activate();$Workbook=$Chart.Chart.ChartData.Workbook;$Workbook.Worksheets.Item(1).Range('B2').Value2=77;$Workbook.Close($true);$Workbook=$null
$Table=$P.Slides.Item(2).Shapes.Item('table_data');if($Table.HasTable -ne -1){throw 'Data placeholder is not native table'};$Table.Table.Cell(2,2).Shape.TextFrame.TextRange.Text='009';$P.Slides.Item(1).Shapes.Item('chart_title').TextFrame.TextRange.Text='Data layout VERIFIED'
$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0)
if($P.Slides.Item(1).Shapes.Placeholders.Count -ne 3 -or $P.Slides.Item(2).Shapes.Placeholders.Count -ne 3){throw 'Placeholders lost on reopen'}
$Values=@($P.Slides.Item(1).Shapes.Item('chart_data').Chart.SeriesCollection(1).Values);if([double]$Values[0] -ne 77 -or $P.Slides.Item(2).Shapes.Item('table_data').Table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '009' -or $P.Slides.Item(1).Shapes.Item('chart_title').TextFrame.TextRange.Text -ne 'Data layout VERIFIED'){throw 'Native data/title edits lost'}
$P.Slides.Item(1).Export((Join-Path $Dir 'chart-reopened.png'),'PNG',1280,720);$P.Slides.Item(2).Export((Join-Path $Dir 'table-reopened.png'),'PNG',1280,720);$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';directory=$Dir;version=[string]$App.Version;placeholderCounts=$Counts;placeholderTypes=$Types} -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message} -Compress}
finally{if($Workbook){try{$Workbook.Close($true)}catch{}};if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__SOURCE__',source.replace("'","''"))
(out/'check.ps1').write_text(ps);print('Opening owned data layout fixture in WPS…',flush=True)
r=subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-EncodedCommand',base64.b64encode(ps.encode('utf-16-le')).decode()],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=90);assert r.returncode==0,r.stderr
result=json.loads(r.stdout.strip());(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
if result.get('directory'):
    src=Path(subprocess.check_output(['wslpath','-u',result['directory']],text=True).strip())
    for name in ['chart.png','table.png','chart-reopened.png','table-reopened.png','edited.pptx']:
        if (src/name).exists():shutil.copy2(src/name,out/name)
print(json.dumps(result,ensure_ascii=False),flush=True);assert result['status']=='passed',result
