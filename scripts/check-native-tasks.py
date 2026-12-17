"""WPS opens the actual Codex browser exports, edits native title/table, saves/reopens."""
from pathlib import Path
import base64
import json
import shutil
import subprocess

root=Path(__file__).resolve().parent.parent;files=[root/'.local/tasks/edited-browser.pptx',root/'.local/tasks/generated-browser.pptx'];assert all(f.exists() for f in files),'Run scripts/check-tasks.py first.'
out=root/'.local/tasks/native';out.mkdir(parents=True,exist_ok=True)
paths=[subprocess.check_output(['wslpath','-w',str(f)],text=True).strip() for f in files]
ps=r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Alerts=$null
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-native-tasks-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null
function Tables($Shapes){foreach($S in $Shapes){if($S.Type -eq 6){Tables $S.GroupItems}elseif($S.HasTable -eq -1){$S}}}
function Texts($Shapes){foreach($S in $Shapes){if($S.Type -eq 6){Texts $S.GroupItems}elseif($S.HasTextFrame -eq -1){[string]$S.TextFrame.TextRange.Text}}}
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1
$Input=Join-Path $Dir 'edited-browser.pptx';$Saved=Join-Path $Dir 'native-edited.pptx';[IO.File]::Copy('__FIRST__',$Input,$true);$P=$App.Presentations.Open($Input,0,0,0)
if($P.Slides.Count -ne 2){throw 'Local task changed other pages'};$S=$P.Slides.Item(1)
if([string]$S.Shapes.Item('task_title').TextFrame.TextRange.Text -ne '网页 Codex 修改已通过' -or [string]$S.Shapes.Item('task_body').TextFrame.TextRange.Text -ne '并发人工编辑保留'){throw 'Approved task or concurrent human text lost'}
$Data=$P.Slides.Item(2);if($Data.Shapes.Item('task_table').HasTable -ne -1 -or $Data.Shapes.Item('task_chart').HasChart -ne -1){throw 'Unchanged data page lost native table/chart'}
if([string]$Data.Shapes.Item('task_table').Table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '001'){throw 'Unchanged native table contents lost'}
$S.Export((Join-Path $Dir 'edited-baseline.png'),'PNG',1280,720);$S.Shapes.Item('task_title').TextFrame.TextRange.Text='Native web task VERIFIED';$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0)
if([string]$P.Slides.Item(1).Shapes.Item('task_title').TextFrame.TextRange.Text -ne 'Native web task VERIFIED'){throw 'Native task title edit lost on reopen'};$P.Close();$P=$null
$Input=Join-Path $Dir 'generated-browser.pptx';$Saved=Join-Path $Dir 'native-generated.pptx';[IO.File]::Copy('__SECOND__',$Input,$true);$P=$App.Presentations.Open($Input,0,0,0)
if($P.Slides.Count -ne 2){throw 'Generated presentation page count differs'}
$Text=(Texts $P.Slides.Item(1).Shapes)-join "`n";if($Text -notlike '*项目进展*' -or $Text -notlike '*团队周会*'){throw 'Generated Chinese cover text lost'}
$Table=@(Tables $P.Slides.Item(2).Shapes);if($Table.Count -ne 1 -or $Table[0].Table.Rows.Count -ne 3 -or $Table[0].Table.Columns.Count -ne 2){throw 'Generated native 3 x 2 table missing'}
if([string]$Table[0].Table.Cell(2,1).Shape.TextFrame.TextRange.Text -ne '编辑器' -or [string]$Table[0].Table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '已完成'){throw 'Generated table text differs'}
$P.Slides.Item(2).Export((Join-Path $Dir 'generated-baseline.png'),'PNG',1280,720);$Table[0].Table.Cell(2,2).Shape.TextFrame.TextRange.Text='NATIVE VERIFIED';$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0)
$Table=@(Tables $P.Slides.Item(2).Shapes);if([string]$Table[0].Table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne 'NATIVE VERIFIED'){throw 'Generated native cell edit lost on reopen'}
$P.Slides.Item(2).Export((Join-Path $Dir 'generated-reopened.png'),'PNG',1280,720);$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';directory=$Dir;version=[string]$App.Version;pages=@(2,2);taskTitleEdited=$true;concurrentHumanTextPreserved=$true;nativeDataPagePreserved=$true;generatedTableEdited=$true;savedAndReopened=$true} -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message} -Compress}
finally{if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__FIRST__',paths[0].replace("'","''")).replace('__SECOND__',paths[1].replace("'","''"))
(out/'check.ps1').write_text(ps);print('Opening actual browser-triggered Codex exports in WPS…',flush=True)
r=subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-EncodedCommand',base64.b64encode(ps.encode('utf-16-le')).decode()],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=90);assert r.returncode==0,r.stderr
result=json.loads(r.stdout.strip());(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
if result.get('directory'):
    src=Path(subprocess.check_output(['wslpath','-u',result['directory']],text=True).strip())
    for name in ['edited-baseline.png','generated-baseline.png','generated-reopened.png','native-edited.pptx','native-generated.pptx']:
        if (src/name).exists():shutil.copy2(src/name,out/name)
print(json.dumps(result,ensure_ascii=False),flush=True);assert result['status']=='passed',result
print('PASS: WPS real Codex edit/generation, native title/table edits and save/reopen',flush=True)
