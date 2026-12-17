# Read only the native drawing/image formats requested by the local paste action.
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type 'using System.Runtime.InteropServices; public static class SuSlideClipboardSequence { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }'
function Native-Format($data) {
  foreach($name in @('Art::GVML ClipFormat','Art::Table ClipFormat')) { if($data.GetDataPresent($name,$false)){return $name} }
  return $null
}
$script:tableStylesHash=$null;$script:tableStylesXml=$null
function Contains-Table($bytes) {
  $stream=$null;$archive=$null;$reader=$null
  try {
    $stream=[IO.MemoryStream]::new($bytes);$archive=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Read)
    foreach($path in @('clipboard/drawings/drawing1.xml','clipboard/drawings/drawingEx.xml')){
      $entry=$archive.GetEntry($path);if(!$entry -or $entry.Length -gt 2000000){continue}
      $reader=[IO.StreamReader]::new($entry.Open());$buffer=[char[]]::new(2000001);$count=$reader.ReadBlock($buffer,0,$buffer.Length);$reader.Dispose();$reader=$null
      if($count -le 2000000 -and [string]::new($buffer,0,$count) -match '<(?:[\w-]+:)?tbl(?:\s|>)'){return $true}
    }
    return $false
  } catch {return $false}
  finally {if($reader){$reader.Dispose()};if($archive){$archive.Dispose()};if($stream){$stream.Dispose()}}
}
function Table-Styles($bytes,$sequence) {
  $sha=[Security.Cryptography.SHA256]::Create()
  try{$hash=([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','')}finally{$sha.Dispose()}
  if($hash -ceq $script:tableStylesHash){return $script:tableStylesXml}
  $app=$null;$presentation=$null;$archive=$null;$reader=$null
  $directory=Join-Path ([IO.Path]::GetTempPath()) ('suslide-table-style-'+[guid]::NewGuid().ToString('N'));[void][IO.Directory]::CreateDirectory($directory)
  try {
    if([SuSlideClipboardSequence]::GetClipboardSequenceNumber() -ne $sequence){return $null}
    $app=New-Object -ComObject KWPP.Application;$presentation=$app.Presentations.Add(0)
    $presentation.PageSetup.SlideWidth=960;$presentation.PageSetup.SlideHeight=540
    $slide=$presentation.Slides.Add(1,12);$shapes=$slide.Shapes.Paste()
    if($shapes.Count -lt 1 -or [SuSlideClipboardSequence]::GetClipboardSequenceNumber() -ne $sequence){return $null}
    $file=Join-Path $directory 'table.pptx';$presentation.SaveAs($file,24);$presentation.Close();$presentation=$null
    $archive=[IO.Compression.ZipFile]::OpenRead($file);$entry=$archive.GetEntry('ppt/tableStyles.xml')
    if(!$entry -or $entry.Length -gt 2000000){return $null}
    $reader=[IO.StreamReader]::new($entry.Open());$xml=$reader.ReadToEnd()
    if([SuSlideClipboardSequence]::GetClipboardSequenceNumber() -ne $sequence){return $null}
    $script:tableStylesHash=$hash;$script:tableStylesXml=$xml;return $xml
  } catch { return $null }
  finally {
    if($reader){$reader.Dispose()};if($archive){$archive.Dispose()}
    if($presentation){try{$presentation.Saved=-1;$presentation.Close()}catch{}}
    if($app){[void][Runtime.InteropServices.Marshal]::ReleaseComObject($app)}
    if([IO.Directory]::Exists($directory)){[IO.Directory]::Delete($directory,$true)}
  }
}
function Render-Objects($request, $data, $sequence) {
  $format=Native-Format $data;if(!$format){return @{error='CLIPBOARD_CHANGED'}}
  $native=$data.GetData($format,$false)
  if ($native -isnot [IO.MemoryStream] -or $native.Length -gt 5242880) { return @{error='CLIPBOARD_CHANGED'} }
  $sha=[Security.Cryptography.SHA256]::Create()
  try { $hash=([BitConverter]::ToString($sha.ComputeHash($native.ToArray()))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
  if ($hash -cne $request.render.snapshot) { return @{error='CLIPBOARD_CHANGED'} }
  $app=$null;$presentation=$null
  $directory=Join-Path ([IO.Path]::GetTempPath()) ('suslide-clipboard-'+[guid]::NewGuid().ToString('N'))
  [void][IO.Directory]::CreateDirectory($directory)
  try {
    $app=New-Object -ComObject KWPP.Application
    $presentation=$app.Presentations.Add(0);$presentation.PageSetup.SlideWidth=960;$presentation.PageSetup.SlideHeight=540
    $slide=$presentation.Slides.Add(1,12);$shapes=$slide.Shapes.Paste()
    if ($shapes.Count -ne $request.render.count -or [SuSlideClipboardSequence]::GetClipboardSequenceNumber() -ne $sequence) { return @{error='CLIPBOARD_CHANGED'} }
    $visibility=@{};Remember-Visibility $shapes $visibility
    foreach($shape in $shapes){$shape.Visible=0}
    $slide.FollowMasterBackground=0;$slide.Background.Fill.Solid()
    $objects=@();$total=0
    foreach($entry in $request.render.objects) {
      $shape=$shapes.Item([int]$entry.path[0]+1)
      $root=$shape;$shape.Visible=-1
      for($i=1;$i -lt $entry.path.Count;$i++) {
        foreach($sibling in $shape.GroupItems){$sibling.Visible=0}
        $shape=$shape.GroupItems.Item([int]$entry.path[$i]+1);$shape.Visible=-1
      }
      Restore-Children $shape $visibility
      if ($entry.hideText -and $shape.HasTextFrame) { $shape.TextFrame.AutoSize=0;$shape.TextFrame.TextRange.Text='' }
      $anchor=@{x=[double]$shape.Left*4/3;y=[double]$shape.Top*4/3;width=[math]::Max(0.01,[double]$shape.Width*4/3);height=[math]::Max(0.01,[double]$shape.Height*4/3)}
      $file=Join-Path $directory 'object.png'
      # Render this isolated member on two backgrounds; recover its own transparent pixels.
      $white=Join-Path $directory 'white.png';$black=Join-Path $directory 'black.png'
      $slide.Background.Fill.ForeColor.RGB=0xFFFFFF;$slide.Export($white,'PNG',2560,1440)
      $slide.Background.Fill.ForeColor.RGB=0;$slide.Export($black,'PNG',2560,1440)
      $box=[SuSlideObjectMatte]::Save($white,$black,$file);$root.Visible=0
      $bounds=if($box[2]){@{x=$box[0]/2.0;y=$box[1]/2.0;width=$box[2]/2.0;height=$box[3]/2.0}}else{$anchor}
      $bytes=[IO.File]::ReadAllBytes($file);$total+=$bytes.Length
      if ($total -gt 8388608) { throw 'Preview limit exceeded' }
      $objects+=@{path=@($entry.path);image=[Convert]::ToBase64String($bytes);bounds=$bounds;anchor=$anchor}
    }
    return @{objects=@($objects)}
  } catch { return @{error='CLIPBOARD_RENDER_FAILED'} }
  finally {
    if($presentation){try{$presentation.Saved=-1;$presentation.Close()}catch{}}
    if($app){[void][Runtime.InteropServices.Marshal]::ReleaseComObject($app)}
    [IO.Directory]::Delete($directory,$true)
  }
}
function Read-Clipboard($request) {
  $bitmap = $null
  try {
  $sequence=[SuSlideClipboardSequence]::GetClipboardSequenceNumber()
  $data = [Windows.Forms.Clipboard]::GetDataObject()
  if (!$data) { return @{} }
  if ($request.render) { return Render-Objects $request $data $sequence }
  $formats = $data.GetFormats($false)
  $nativeFormat = Native-Format $data
  if (!$nativeFormat -and !$request.image) { return @{} }
  $png = $null
  if ($formats -contains 'PNG') {
    $stream = $data.GetData('PNG', $false)
    if ($stream -is [IO.MemoryStream] -and $stream.Length -le 5242880) { $png = $stream.ToArray(); $bitmap = [Drawing.Bitmap]::new([IO.MemoryStream]::new($png)) }
  }
  if (!$bitmap -and $data.GetDataPresent([Windows.Forms.DataFormats]::Bitmap)) {
    $bitmap = $data.GetData([Windows.Forms.DataFormats]::Bitmap)
  }
  $matches = $request.empty -and !$request.preview -and !$request.text
  if ($request.preview -and $bitmap -and $bitmap.Width -eq $request.preview.width -and $bitmap.Height -eq $request.preview.height) {
    $matches = $true; $i = 0
    for ($y = 1; $y -le 5; $y++) { for ($x = 1; $x -le 5; $x++) {
      $color = $bitmap.GetPixel([math]::Floor($bitmap.Width*$x/6),[math]::Floor($bitmap.Height*$y/6))
      foreach ($channel in @($color.R,$color.G,$color.B,$color.A)) { if ([math]::Abs($channel-$request.preview.pixels[$i]) -gt 3) { $matches = $false }; $i++ }
    } }
  } elseif ($request.text) {
    $matches = $data.GetDataPresent([Windows.Forms.DataFormats]::UnicodeText) -and ([string]$data.GetData([Windows.Forms.DataFormats]::UnicodeText)).Trim() -ceq ([string]$request.text).Trim()
  }
  $result = @{}
  if ($matches) {
    if ($nativeFormat) { $native = $data.GetData($nativeFormat,$false); if ($native -is [IO.MemoryStream] -and $native.Length -le 5242880) {
      $bytes=$native.ToArray();$result.gvml = [Convert]::ToBase64String($bytes)
      if($nativeFormat -eq 'Art::Table ClipFormat' -or (Contains-Table $bytes)){$styles=Table-Styles $bytes $sequence;if($styles){$result.tableStyles=$styles}}
    } }
    if (!$png -and $request.image -and $bitmap -and $bitmap.Width * $bitmap.Height -le 40000000) {
      $buffer = [IO.MemoryStream]::new(); $bitmap.Save($buffer, [Drawing.Imaging.ImageFormat]::Png)
      if ($buffer.Length -le 5242880) { $png = $buffer.ToArray() }; $buffer.Dispose()
    }
    if ($png -and $request.image) { $result.image = [Convert]::ToBase64String($png) }
  }
  if([SuSlideClipboardSequence]::GetClipboardSequenceNumber() -ne $sequence){return @{}}
  return $result
  } finally { if ($bitmap) { $bitmap.Dispose() } }
}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try { [Console]::WriteLine(((Read-Clipboard ($line | ConvertFrom-Json)) | ConvertTo-Json -Depth 12 -Compress)) }
  catch { [Console]::WriteLine('{}') }
}
