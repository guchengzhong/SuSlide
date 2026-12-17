"""WPS reopen/edit/save verification for the actual colored-label browser export."""
from pathlib import Path
import base64,json,subprocess,shutil
root=Path(__file__).resolve().parent.parent
output=root/'.local/native-office-text';output.mkdir(exist_ok=True)
source=subprocess.check_output(['wslpath','-w',str(root/'.local/office-text-export.pptx')],text=True).strip()
ps=r'''
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$ErrorActionPreference='Stop';$app=$null;$p=$null;$alerts=$null
$dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-label-'+[guid]::NewGuid().ToString('N'));[void][IO.Directory]::CreateDirectory($dir)
$source=Join-Path $dir 'source.pptx';$saved=Join-Path $dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$source,$true)
function Read-Shapes($shapes) {
 foreach($shape in $shapes) {
  if($shape.Type -eq 6){Read-Shapes $shape.GroupItems}
  elseif($shape.HasTextFrame -and $shape.TextFrame.HasText){[void]$texts.Add($shape)}
  elseif($shape.Type -ne 13){[void]$fills.Add([int]$shape.Fill.ForeColor.RGB)}
 }
}
try {
 $app=New-Object -ComObject KWPP.Application;$alerts=$app.DisplayAlerts;$app.DisplayAlerts=1
 $p=$app.Presentations.Open($source,0,0,0);$slide=$p.Slides.Item(1)
 $texts=[Collections.ArrayList]::new();$fills=[Collections.ArrayList]::new();Read-Shapes $slide.Shapes
 if($texts.Count -ne 2 -or $fills -notcontains 0xA04A20 -or $fills -notcontains 0x40A020){throw 'Colored text or backgrounds were lost'}
 foreach($text in $texts){if([int]$text.TextFrame.TextRange.Font.Color.RGB -ne 0xFFFFFF){throw 'White text style was lost'}}
 $slide.Export((Join-Path $dir 'baseline.png'),'PNG',1280,720)
 foreach($text in $texts){$text.TextFrame.TextRange.Text='EDITED '+$text.TextFrame.TextRange.Text}
 $p.SaveAs($saved,24);$p.Close();$p=$null
 $p=$app.Presentations.Open($saved,-1,0,0);$texts.Clear();$fills.Clear();$slide=$p.Slides.Item(1);Read-Shapes $slide.Shapes
 if($texts.Count -ne 2 -or $fills -notcontains 0xA04A20 -or $fills -notcontains 0x40A020){throw 'Reopened backgrounds/text mismatch'}
 foreach($text in $texts){if($text.TextFrame.TextRange.Text -notlike 'EDITED *' -or [int]$text.TextFrame.TextRange.Font.Color.RGB -ne 0xFFFFFF){throw 'Saved text edits/color mismatch'}}
 $slide.Export((Join-Path $dir 'reopened.png'),'PNG',1280,720);$p.Close();$p=$null
 [Console]::WriteLine((@{status='passed';version=[string]$app.Version;directory=$dir;editableTexts=$texts.Count;whiteTexts=$true;backgrounds=$fills.ToArray()}|ConvertTo-Json -Compress))
} finally {if($p){try{$p.Close()}catch{}};if($app){if($null -ne $alerts){$app.DisplayAlerts=$alerts};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($app)}}
'''.replace('__SOURCE__',source.replace("'","''"))
(output/'check.ps1').write_text(ps)
r=subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-STA','-EncodedCommand',base64.b64encode(ps.encode('utf-16-le')).decode()],capture_output=True,text=True,encoding='utf-8-sig',errors='replace',timeout=90)
assert r.returncode==0,r.stderr
result=json.loads(r.stdout.strip());assert result['status']=='passed'
directory=Path(subprocess.check_output(['wslpath','-u',result['directory']],text=True).strip())
for filename in ['edited.pptx','baseline.png','reopened.png']:shutil.copy2(directory/filename,output/filename)
(output/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
print('PASS: WPS 实际打开彩色标签、修改白字、保存重开，填充与文字颜色保持',json.dumps(result),flush=True)
