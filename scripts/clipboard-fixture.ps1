# Owned WPS fixture; keep the previous IDataObject private and restore only our write.
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;

public static class FixtureClipboard {
 static IntPtr original;
 [DllImport("ole32.dll")] static extern int OleGetClipboard(out IntPtr data);
 [DllImport("ole32.dll")] static extern int OleSetClipboard(IntPtr data);
 [DllImport("ole32.dll")] public static extern int OleFlushClipboard();
 [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
 public static void Capture() { Marshal.ThrowExceptionForHR(OleGetClipboard(out original)); }
 public static void Release(bool restore) { if(original==IntPtr.Zero)return; if(restore){OleSetClipboard(original);OleFlushClipboard();} Marshal.Release(original);original=IntPtr.Zero; }
}
'@
[FixtureClipboard]::Capture()
function Wait-Drawing($sequence) {
 for($i=0;$i -lt 50;$i++) {
  if([FixtureClipboard]::GetClipboardSequenceNumber() -ne $sequence){throw 'Clipboard changed during fixture setup'}
  $data=[Windows.Forms.Clipboard]::GetDataObject();$png=$data.GetData('PNG',$false);$native=$data.GetData('Art::GVML ClipFormat',$false)
  if($png -is [IO.MemoryStream] -and $png.Length -gt 8 -and $native -is [IO.MemoryStream] -and $native.Length -gt 4){$bytes=$native.ToArray();if($bytes[0] -eq 80 -and $bytes[1] -eq 75){return}}
  Start-Sleep -Milliseconds 40
 }
 throw 'WPS clipboard drawing was not ready'
}
function Wait-Control {
 $deadline=[DateTime]::UtcNow.AddSeconds(90)
 while(-not [IO.File]::Exists('__CONTROL__')) { if([DateTime]::UtcNow -gt $deadline){return 'done'}; Start-Sleep -Milliseconds 100 }
 $command=[IO.File]::ReadAllText('__CONTROL__');[IO.File]::Delete('__CONTROL__');return $command
}
$p=$null;$app=$null;$sequence=0
try {
 $app=New-Object -ComObject KWPP.Application
 $p=$app.Presentations.Add(0);$slide=$p.Slides.Add(1,12)
 $text=$slide.Shapes.AddTextbox(1,60,40,400,70);$text.TextFrame.TextRange.Text='SUSLIDE native clipboard';$text.TextFrame.TextRange.Font.Size=28;$text.TextFrame.TextRange.Font.Bold=-1
 $shape=$slide.Shapes.AddShape(1,60,150,180,90);$shape.Fill.ForeColor.RGB=255
 $ellipse=$slide.Shapes.AddShape(9,300,160,90,70)
 [void]$slide.Shapes.Range(@(2,3)).Group()
 [void]$slide.Shapes.AddPicture('__IMAGE__',0,-1,440,150,120,80)
 $slide.Shapes.Range(@(1,2,3)).Copy();$sequence=[FixtureClipboard]::GetClipboardSequenceNumber()
 Wait-Drawing $sequence
 [Console]::WriteLine('{"ready":true,"source":"WPS 12"}')
 # The parent writes a private control file after browser checks.
 $command=Wait-Control
 if($command -in @('unsupported','mixed')) {
   $star=$slide.Shapes.AddShape(12,60,60,200,200)
   $star.TextFrame.TextRange.Text='Editable label';$star.TextFrame.TextRange.Font.Size=22;$star.TextFrame.TextRange.Font.Color.RGB=0xFFFFFF
   if($command -eq 'mixed'){$slide.Shapes.Range(@(1..$slide.Shapes.Count)).Copy()}else{$star.Copy()}
   $sequence=[FixtureClipboard]::GetClipboardSequenceNumber();Wait-Drawing $sequence
   [Console]::WriteLine('{"ready":true,"unsupported":true}')
   [void](Wait-Control)
 }
} finally {
 [FixtureClipboard]::Release(($sequence -ne 0 -and [FixtureClipboard]::GetClipboardSequenceNumber() -eq $sequence))
 if($p){$p.Saved=-1;$p.Close()}
 if($app){[void][Runtime.InteropServices.Marshal]::ReleaseComObject($app)}
}
