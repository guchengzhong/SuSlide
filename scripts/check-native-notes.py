"""WPS reads/edits native speaker notes from the browser download, saves and reopens."""
from pathlib import Path
import base64
import json
import shutil
import subprocess
from playwright.sync_api import sync_playwright

root=Path(__file__).resolve().parent.parent;source_file=root/'.local/notes-browser.pptx';assert source_file.exists(),'Run scripts/check-notes.py first.'
out=root/'.local/native-notes';out.mkdir(parents=True,exist_ok=True);source=subprocess.check_output(['wslpath','-w',str(source_file)],text=True).strip()
ps=r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Alerts=$null
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-native-notes-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null
$Input=Join-Path $Dir 'notes.pptx';$Saved=Join-Path $Dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$Input,$true)
function NoteBody($Slide){foreach($Shape in $Slide.NotesPage.Shapes){if($Shape.Type -eq 14 -and $Shape.PlaceholderFormat.Type -eq 2){return $Shape}};throw 'No native notes body placeholder'}
function Normalize([string]$Text){return $Text.Replace("`r`n","`n").Replace("`r","`n").TrimEnd("`n")}
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1;$P=$App.Presentations.Open($Input,0,0,0)
if($P.Slides.Count -ne 2){throw 'Page count changed'}
$N=NoteBody $P.Slides.Item(1);$Initial=Normalize ([string]$N.TextFrame.TextRange.Text)
if($Initial -ne "最终第一页面讲稿中文 & <重点>`n第二段"){throw "First native notes text differs: $Initial"}
$Second=Normalize ([string](NoteBody $P.Slides.Item(2)).TextFrame.TextRange.Text);if($Second -ne '第二页演讲者专属提示'){throw 'Second page notes differ'}
$P.Slides.Item(1).Export((Join-Path $Dir 'baseline.png'),'PNG',1280,720)
$NewText="WPS 原生编辑讲稿 & <保留>`n第二段 VERIFIED";$N.TextFrame.TextRange.Text=$NewText
$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0)
if((Normalize ([string](NoteBody $P.Slides.Item(1)).TextFrame.TextRange.Text)) -ne $NewText){throw 'Native notes edit lost after reopen'}
if((Normalize ([string](NoteBody $P.Slides.Item(2)).TextFrame.TextRange.Text)) -ne $Second){throw 'Other page notes changed'}
foreach($S in $P.Slides){foreach($Shape in $S.Shapes){if($Shape.HasTextFrame -eq -1 -and [string]$Shape.TextFrame.TextRange.Text -like '*讲稿*'){throw 'Speaker notes leaked into audience slide shapes'}}}
$P.Slides.Item(1).Export((Join-Path $Dir 'reopened.png'),'PNG',1280,720);$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';directory=$Dir;version=[string]$App.Version;pages=2;nativeNotesRead=$true;nativeNotesEdited=$true;reopened=$true;audienceSlidesExcludeNotes=$true} -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message} -Compress}
finally{if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__SOURCE__',source.replace("'","''"))
(out/'check.ps1').write_text(ps);print('Opening browser speaker notes in WPS…',flush=True)
r=subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-EncodedCommand',base64.b64encode(ps.encode('utf-16-le')).decode()],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=90);assert r.returncode==0,r.stderr
result=json.loads(r.stdout.strip());(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
if result.get('directory'):
    src=Path(subprocess.check_output(['wslpath','-u',result['directory']],text=True).strip())
    for name in ['baseline.png','reopened.png','edited.pptx']:
        if (src/name).exists():shutil.copy2(src/name,out/name)
print(json.dumps(result,ensure_ascii=False),flush=True);assert result['status']=='passed',result
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch();page=browser.new_page()
    result['pixels']=page.evaluate('''async data=>{const images=await Promise.all(data.map(b64=>new Promise(resolve=>{const i=new Image();i.onload=()=>resolve(i);i.src='data:image/png;base64,'+b64})));const pixels=images.map(i=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);return x.getImageData(0,0,c.width,c.height).data});let different=0;for(let i=0;i<pixels[0].length;i++)if(pixels[0][i]!==pixels[1][i])different++;return {different,width:images[0].width,height:images[0].height}}''',[base64.b64encode((out/name).read_bytes()).decode() for name in ['baseline.png','reopened.png']]);browser.close()
assert result['pixels']['different']==0,'Editing notes changed rendered audience slide pixels'
(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
print('PASS: WPS native notes read/edit/save/reopen, second page preserved, audience pixels unchanged',flush=True)
