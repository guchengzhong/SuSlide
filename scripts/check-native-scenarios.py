"""Actual WPS open/edit/save/reopen for the three complete scenario exports."""
from pathlib import Path
import base64
import json
import shutil
import subprocess

root=Path(__file__).resolve().parent.parent;out=root/'.local/scenarios/native';out.mkdir(parents=True,exist_ok=True)
paths={k:subprocess.check_output(['wslpath','-w',str(root/f'.local/scenarios/{k}.pptx')],text=True).strip() for k in ['report','teaching','pictures']}
ps=r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Workbook=$null;$Alerts=$null;$Stage='create app'
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-native-scenarios-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null
function Render($Presentation,$Prefix){for($i=1;$i -le $Presentation.Slides.Count;$i++){$Presentation.Slides.Item($i).Export((Join-Path $Dir ($Prefix+'-'+$i+'.png')),'PNG',1280,720)}}
try{
$App=New-Object -ComObject KWPP.Application;$Version=[string]$App.Version;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1
$Stage='open report';$Input=Join-Path $Dir 'report.pptx';[IO.File]::Copy('__REPORT__',$Input,$true);$P=$App.Presentations.Open($Input,0,0,0)
if($P.Slides.Count -ne 3){throw 'Report page count differs'};$Table=$P.Slides.Item(2).Shapes.Item('report_metrics_table');$Line=$P.Slides.Item(2).Shapes.Item('report_trend_chart');$Pie=$P.Slides.Item(3).Shapes.Item('report_share_chart')
if($Table.HasTable -ne -1 -or $Line.HasChart -ne -1 -or $Pie.HasChart -ne -1){throw 'Report data objects were rasterized'}
$Values=@($Line.Chart.SeriesCollection(1).Values);$Sum=($Values|Measure-Object -Sum).Sum;$Parts=@($Pie.Chart.SeriesCollection(1).Values)
if([string]$P.Slides.Item(1).Shapes.Item('report_value_0').TextFrame.TextRange.Text -ne '97' -or [string]$Table.Table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '97' -or $Sum -ne 97 -or ($Parts|Measure-Object -Sum).Sum -ne 100){throw 'Report cover/table/chart numbers inconsistent'}
$Stage='edit report';Render $P 'report';$Table.Table.Cell(2,2).Shape.TextFrame.TextRange.Text='98';$P.Slides.Item(1).Shapes.Item('report_value_0').TextFrame.TextRange.Text='98';$Line.Chart.ChartData.Activate();$Workbook=$Line.Chart.ChartData.Workbook;$Workbook.Worksheets.Item(1).Range('B2').Value2=20;$Workbook.Close($true);$Workbook=$null
$Stage='save report';$Saved=Join-Path $Dir 'report-edited.pptx';$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0);$Values=@($P.Slides.Item(2).Shapes.Item('report_trend_chart').Chart.SeriesCollection(1).Values)
if([string]$P.Slides.Item(1).Shapes.Item('report_value_0').TextFrame.TextRange.Text -ne '98' -or [string]$P.Slides.Item(2).Shapes.Item('report_metrics_table').Table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '98' -or ($Values|Measure-Object -Sum).Sum -ne 98){throw 'Native report edits lost on reopen'};$P.Close();$P=$null
$Stage='open teaching';$Input=Join-Path $Dir 'teaching.pptx';[IO.File]::Copy('__TEACHING__',$Input,$true);$P=$App.Presentations.Open($Input,0,0,0)
if($P.Slides.Count -ne 3 -or [string]$P.Slides.Item(1).Shapes.Item('teach_cover_title').TextFrame.TextRange.Text -notlike '*二分查找*'){throw 'Teaching content missing'}
$S=$P.Slides.Item(2);$Group=$S.Shapes.Item('teach_group_1');$Arrow=$S.Shapes.Item('teach_arrow_0');if($Group.Type -ne 6 -or $Arrow.ConnectorFormat.BeginConnected -ne -1 -or $Arrow.ConnectorFormat.EndConnected -ne -1){throw 'Teaching group or native connector missing'}
$Target=[string]$Arrow.ConnectorFormat.EndConnectedShape.Name;if($Target -notin @('teach_step_1','teach_group_1')){throw 'Teaching connector points to another object'};$WidthBefore=[double]$Arrow.Width;Render $P 'teaching'
$Stage='move teaching group';$S=$P.Slides.Item(2);$Group=$S.Shapes.Item('teach_group_1');$Group.Left=[double]$Group.Left+18;$Stage='edit teaching text';$Group.GroupItems.Item('teach_step_text_1').TextFrame.TextRange.Text='取中点 VERIFIED'
$Stage='save teaching';$Saved=Join-Path $Dir 'teaching-edited.pptx';$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0);$S=$P.Slides.Item(2);$Arrow=$S.Shapes.Item('teach_arrow_0')
if([string]$S.Shapes.Item('teach_group_1').GroupItems.Item('teach_step_text_1').TextFrame.TextRange.Text -ne '取中点 VERIFIED' -or $Arrow.ConnectorFormat.EndConnected -ne -1){throw 'Teaching native group text or connection lost'}
$WidthAfter=[double]$Arrow.Width;if([math]::Abs($WidthAfter-$WidthBefore) -lt 10){throw 'Native connector did not follow moved teaching group'};$P.Close();$P=$null
$Stage='open pictures';$Input=Join-Path $Dir 'pictures.pptx';[IO.File]::Copy('__PICTURES__',$Input,$true);$P=$App.Presentations.Open($Input,0,0,0)
if($P.Slides.Count -ne 3){throw 'Picture introduction page count differs'};$Image=$P.Slides.Item(3).Shapes.Item('photo_story_image');$CropBefore=[double]$Image.PictureFormat.CropLeft;$LeftBefore=[double]$Image.Left
if($CropBefore -le 0 -or $P.Slides.Item(2).Shapes.Item('photo_gallery_0').Type -ne 13){throw 'Original gallery image or native crop missing'}
Render $P 'pictures';$Image.Left=$LeftBefore+12;$P.Slides.Item(1).Shapes.Item('photo_cover_title').TextFrame.TextRange.Text='图文介绍 VERIFIED'
$Stage='save pictures';$Saved=Join-Path $Dir 'pictures-edited.pptx';$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0);$Image=$P.Slides.Item(3).Shapes.Item('photo_story_image')
if([math]::Abs([double]$Image.Left-($LeftBefore+12)) -gt .1 -or [math]::Abs([double]$Image.PictureFormat.CropLeft-$CropBefore) -gt .1 -or [string]$P.Slides.Item(1).Shapes.Item('photo_cover_title').TextFrame.TextRange.Text -ne '图文介绍 VERIFIED'){throw 'Picture crop, geometry or editable text lost on reopen'};$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';directory=$Dir;version=$Version;scenarioPages=@(3,3,3);reportValues=@(97,98);teachingConnectedTarget=$Target;connectorWidths=@($WidthBefore,$WidthAfter);pictureCrop=$CropBefore;nativeEditSaveReopen=$true} -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message;stage=$Stage;position=$_.InvocationInfo.ScriptLineNumber} -Compress}
finally{if($Workbook){try{$Workbook.Close($true)}catch{}};if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''
for key,path in paths.items():ps=ps.replace('__'+key.upper()+'__',path.replace("'","''"))
(out/'check.ps1').write_text(ps);print('Opening three complete scenario exports in WPS…',flush=True)
r=subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-EncodedCommand',base64.b64encode(ps.encode('utf-16-le')).decode()],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=90);assert r.returncode==0,r.stderr
result=json.loads(r.stdout.strip());(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
if result.get('directory'):
    src=Path(subprocess.check_output(['wslpath','-u',result['directory']],text=True).strip())
    for f in src.iterdir():
        if f.suffix.lower() in ['.png','.pptx']:shutil.copy2(f,out/f.name)
print(json.dumps(result,ensure_ascii=False),flush=True);assert result['status']=='passed',result
print('PASS: WPS data accuracy, teaching native connection, picture crop, editable content and save/reopen',flush=True)
