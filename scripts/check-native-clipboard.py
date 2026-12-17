"""Open the actual clipboard round-trip export in WPS, edit, save and reopen."""
from pathlib import Path
import base64,json,subprocess,shutil
root=Path(__file__).resolve().parent.parent
source=root/'.local/clipboard-export.pptx';assert source.exists(),'Run scripts/check-clipboard.py first'
output=root/'.local/native-clipboard';output.mkdir(exist_ok=True)
windows_source=subprocess.check_output(['wslpath','-w',str(source)],text=True).strip()
ps=r'''
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$ErrorActionPreference='Stop';$app=$null;$p=$null;$alerts=$null
$dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-clipboard-'+[guid]::NewGuid().ToString('N'));[void][IO.Directory]::CreateDirectory($dir)
$source=Join-Path $dir 'source.pptx';$saved=Join-Path $dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$source,$true)
try {
 $app=New-Object -ComObject KWPP.Application;$alerts=$app.DisplayAlerts;$app.DisplayAlerts=1
 $p=$app.Presentations.Open($source,0,0,0);$slide=$p.Slides.Item(2)
 if($slide.Shapes.Count -ne 3){throw 'Expected a text, native group and picture'}
 $text=$null;$group=$null;$picture=$null
 foreach($shape in $slide.Shapes){if($shape.Type -eq 6){$group=$shape}elseif($shape.Type -eq 13){$picture=$shape}elseif($shape.HasTextFrame -and $shape.TextFrame.HasText){$text=$shape}}
 if(!$text -or !$group -or !$picture -or $group.GroupItems.Count -ne 2){throw 'Clipboard content was flattened'}
 $text.TextFrame.TextRange.Text='Clipboard WPS roundtrip VERIFIED'
 $left=[double]$group.Left;$group.Left=$left+12
 $crop=[double]$picture.PictureFormat.CropLeft;$picture.PictureFormat.CropLeft=$crop+1
 $slide.Export((Join-Path $dir 'baseline.png'),'PNG',1280,720)
 $p.SaveAs($saved,24);$p.Close();$p=$null
 $p=$app.Presentations.Open($saved,-1,0,0);$slide=$p.Slides.Item(2)
 $found=$false;$groupLeft=$null;$cropAfter=$null
 foreach($shape in $slide.Shapes){if($shape.Type -eq 6){$groupLeft=[double]$shape.Left}elseif($shape.Type -eq 13){$cropAfter=[double]$shape.PictureFormat.CropLeft}elseif($shape.HasTextFrame -and $shape.TextFrame.HasText){$found=$shape.TextFrame.TextRange.Text -eq 'Clipboard WPS roundtrip VERIFIED'}}
 if(!$found -or [math]::Abs($groupLeft-$left-12) -gt .05 -or [math]::Abs($cropAfter-$crop-1) -gt .05){throw 'Edits did not survive WPS reopen'}
 $slide.Export((Join-Path $dir 'reopened.png'),'PNG',1280,720);$p.Close();$p=$null
 [Console]::WriteLine((@{status='passed';version=[string]$app.Version;directory=$dir;text=$found;groupShift=($groupLeft-$left);cropChange=($cropAfter-$crop)}|ConvertTo-Json -Compress))
} finally {if($p){try{$p.Close()}catch{}};if($app){if($null -ne $alerts){$app.DisplayAlerts=$alerts};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($app)}}
'''.replace('__SOURCE__',windows_source.replace("'","''"))
(output/'check.ps1').write_text(ps)
r=subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-STA','-EncodedCommand',base64.b64encode(ps.encode('utf-16-le')).decode()],capture_output=True,text=True,encoding='utf-8-sig',errors='replace',timeout=90)
assert r.returncode==0,r.stderr
result=json.loads(r.stdout.strip());assert result['status']=='passed'
directory=Path(subprocess.check_output(['wslpath','-u',result['directory']],text=True).strip())
for filename in ['edited.pptx','baseline.png','reopened.png']:shutil.copy2(directory/filename,output/filename)
(output/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
print('PASS: WPS 12 剪贴板→网页编辑→原生 PPTX→WPS 编辑保存重开',json.dumps(result),flush=True)
