"""Open actual browser-exported native comments in WPS; add/delete/save/reopen."""
from pathlib import Path
import base64
import json
import shutil
import subprocess
import xml.etree.ElementTree as ET
import zipfile

root=Path(__file__).resolve().parent.parent;source_file=root/'.local/comments-browser.pptx'
assert source_file.exists(),'Run scripts/check-comments.py first.'
out=root/'.local/native-comments';out.mkdir(parents=True,exist_ok=True)
ns={'p':'http://schemas.openxmlformats.org/presentationml/2006/main'}
with zipfile.ZipFile(source_file) as z:
    authors={a.attrib['id']:a.attrib['name'] for a in ET.fromstring(z.read('ppt/commentAuthors.xml'))}
    slides=[]
    for i in range(1,3):
        path=f'ppt/comments/comment{i}.xml';slides.append([{'text':c.find('p:text',ns).text,'author':authors[c.attrib['authorId']]} for c in ET.fromstring(z.read(path))] if path in z.namelist() else [])
expected=base64.b64encode(json.dumps({'slides':slides},ensure_ascii=False).encode()).decode()
source=subprocess.check_output(['wslpath','-w',str(source_file)],text=True).strip()
ps=r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Alerts=$null
$Expected=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__EXPECTED__'))|ConvertFrom-Json
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-native-comments-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null
$Input=Join-Path $Dir 'comments.pptx';$Saved=Join-Path $Dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$Input,$true)
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1;$P=$App.Presentations.Open($Input,0,0,0)
if($P.Slides.Count -ne 2){throw 'Page count changed'};$Positions=@();$Total=0
for($i=1;$i -le $P.Slides.Count;$i++){
  $S=$P.Slides.Item($i);$Wanted=@($Expected.slides[$i-1]);if($S.Comments.Count -ne $Wanted.Count){throw "Native comment count differs on page $i"}
  for($j=1;$j -le $S.Comments.Count;$j++){
    $C=$S.Comments.Item($j);$W=$Wanted[$j-1]
    if(([string]$C.Text).Replace("`r`n","`n").Replace("`r","`n") -ne [string]$W.text -or [string]$C.Author -ne [string]$W.author){throw "Native comment text/author differs at page $i index $j"}
    if($C.Left -lt 0 -or $C.Left -ge $P.PageSetup.SlideWidth -or $C.Top -lt 0 -or $C.Top -ge $P.PageSetup.SlideHeight){throw 'Native comment anchor outside slide bounds'}
    $Positions+=@{page=$i;left=[double]$C.Left;top=[double]$C.Top};$Total++
  }
}
$S=$P.Slides.Item(1);$S.Export((Join-Path $Dir 'baseline.png'),'PNG',1280,720)
$Removed=[string]$S.Comments.Item(1).Text;$NewText='WPS 原生新增评论 & <保留>';[void]$S.Comments.Add(72,36,'WPS 验收成员','WP',$NewText);$S.Comments.Item(1).Delete()
$S.Shapes.Item('__OBJECT__').TextFrame.TextRange.Text='Native comments VERIFIED'
$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0)
if($P.Slides.Count -ne 2 -or [string]$P.Slides.Item(1).Shapes.Item('__OBJECT__').TextFrame.TextRange.Text -ne 'Native comments VERIFIED'){throw 'Native body edit lost after reopen'}
$Reopened=0;$Found=$false
for($i=1;$i -le 2;$i++){
  $S=$P.Slides.Item($i);$Reopened+=$S.Comments.Count
  for($j=1;$j -le $S.Comments.Count;$j++){$C=$S.Comments.Item($j);if([string]$C.Text -eq $NewText){$Found=$true};if([string]$C.Text -eq $Removed){throw 'Deleted native comment returned'}}
}
if(!$Found -or $Reopened -ne $Total){throw 'Native comment addition/deletion lost after reopen'}
$P.Slides.Item(1).Export((Join-Path $Dir 'reopened.png'),'PNG',1280,720);$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';directory=$Dir;version=[string]$App.Version;pages=2;nativeComments=$Total;positions=$Positions;addDeleteReopen=$true;bodyEdit=$true} -Depth 6 -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message} -Compress}
finally{if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''
with zipfile.ZipFile(source_file) as z:
    xml=ET.fromstring(z.read('ppt/slides/slide1.xml'));object_name=next(n.attrib['name'] for n in xml.findall('.//p:cNvPr',ns) if n.attrib.get('name','').startswith('comment_title_'))
ps=ps.replace('__SOURCE__',source.replace("'","''")).replace('__EXPECTED__',expected).replace('__OBJECT__',object_name)
(out/'check.ps1').write_text(ps);print('Opening browser native comments in WPS…',flush=True)
r=subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-EncodedCommand',base64.b64encode(ps.encode('utf-16-le')).decode()],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=90);assert r.returncode==0,r.stderr
result=json.loads(r.stdout.strip());(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
if result.get('directory'):
    src=Path(subprocess.check_output(['wslpath','-u',result['directory']],text=True).strip())
    for name in ['baseline.png','reopened.png','edited.pptx']:
        if (src/name).exists():shutil.copy2(src/name,out/name)
print(json.dumps(result,ensure_ascii=False),flush=True);assert result['status']=='passed',result
print('PASS: WPS native comment counts, text/authors, anchor bounds, add/delete, body editing and save/reopen',flush=True)
