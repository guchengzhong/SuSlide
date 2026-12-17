[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
$ErrorActionPreference='Stop'
$app=$null;$presentation=$null;$alerts=$null;$security=$null;$directory=$null
try {
  $initial=[Console]::ReadLine() | ConvertFrom-Json
  $directory=Join-Path ([IO.Path]::GetTempPath()) ('suslide-file-preview-'+[guid]::NewGuid().ToString('N'))
  [void][IO.Directory]::CreateDirectory($directory)
  $app=New-Object -ComObject KWPP.Application
  $alerts=$app.DisplayAlerts;$app.DisplayAlerts=1
  try {$security=$app.AutomationSecurity;$app.AutomationSecurity=3} catch {}
  $presentation=$app.Presentations.Open([string]$initial.file,0,0,0)
  [Console]::WriteLine('{"ready":true}')
  while($line=[Console]::ReadLine()) {
    $request=$line | ConvertFrom-Json
    if($request.close){break}
    try {
      $slide=$presentation.Slides.Item([int]$request.slideIndex+1)
      $visibility=@{};Remember-Visibility $slide.Shapes $visibility
      $background=$slide.FollowMasterBackground;$slide.FollowMasterBackground=0
      $masterShapes=$slide.DisplayMasterShapes;$slide.DisplayMasterShapes=0
      $slide.Background.Fill.Solid()
      foreach($shape in $slide.Shapes){$shape.Visible=0}
      $objects=@();$total=0
      foreach($entry in $request.objects) {
        $shape=$slide.Shapes.Item([int]$entry.path[0]+1);$root=$shape;$shape.Visible=-1
        for($i=1;$i -lt $entry.path.Count;$i++) {
          foreach($sibling in $shape.GroupItems){$sibling.Visible=0}
          $shape=$shape.GroupItems.Item([int]$entry.path[$i]+1);$shape.Visible=-1
        }
        if([string]$shape.Id -cne [string]$entry.shapeId){throw 'Source object mismatch'}
        Restore-Children $shape $visibility
        $text=$null
        if($entry.hideText -and $shape.HasTextFrame){$text=[string]$shape.TextFrame.TextRange.Text;$shape.TextFrame.AutoSize=0;$shape.TextFrame.TextRange.Text=''}
        $white=Join-Path $directory 'white.png';$black=Join-Path $directory 'black.png';$file=Join-Path $directory 'object.png'
        $slide.Background.Fill.ForeColor.RGB=0xFFFFFF;$slide.Export($white,'PNG',2560,1440)
        $slide.Background.Fill.ForeColor.RGB=0;$slide.Export($black,'PNG',2560,1440)
        $box=[SuSlideObjectMatte]::Save($white,$black,$file);$root.Visible=0
        if($null -ne $text){$shape.TextFrame.TextRange.Text=$text}
        $bytes=[IO.File]::ReadAllBytes($file);$total+=$bytes.Length
        if($total -gt 16777216){throw 'Preview limit exceeded'}
        $bounds=if($box[2]){@{x=$box[0]/2.0;y=$box[1]/2.0;width=$box[2]/2.0;height=$box[3]/2.0}}else{$null}
        $objects+=@{image=[Convert]::ToBase64String($bytes);bounds=$bounds}
      }
      foreach($shape in $slide.Shapes){$shape.Visible=$visibility[[string]$shape.Id];Restore-Children $shape $visibility}
      $slide.FollowMasterBackground=$background;$slide.DisplayMasterShapes=$masterShapes
      [Console]::WriteLine((@{objects=@($objects)} | ConvertTo-Json -Compress -Depth 8))
    } catch {[Console]::WriteLine('{"error":"PPTX_PREVIEW_FAILED"}')}
  }
} catch {[Console]::WriteLine('{"error":"PPTX_PREVIEW_UNAVAILABLE"}')}
finally {
  if($presentation){try{$presentation.Saved=-1;$presentation.Close()}catch{}}
  if($app){if($null -ne $alerts){$app.DisplayAlerts=$alerts};if($null -ne $security){try{$app.AutomationSecurity=$security}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($app)}
  if($directory){try{[IO.Directory]::Delete($directory,$true)}catch{}}
}
