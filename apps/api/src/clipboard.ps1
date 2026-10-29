# Read only the native drawing/image formats requested by the local paste action.
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
function Read-Clipboard($request) {
  $bitmap = $null
  try {
  $data = [Windows.Forms.Clipboard]::GetDataObject()
  if (!$data) { return @{} }
  $formats = $data.GetFormats($false)
  $nativeFormat = $formats | Where-Object { $_ -eq 'Art::GVML ClipFormat' } | Select-Object -First 1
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
    if ($nativeFormat) { $native = $data.GetData($nativeFormat,$false); if ($native -is [IO.MemoryStream] -and $native.Length -le 5242880) { $result.gvml = [Convert]::ToBase64String($native.ToArray()) } }
    if (!$png -and $request.image -and $bitmap -and $bitmap.Width * $bitmap.Height -le 40000000) {
      $buffer = [IO.MemoryStream]::new(); $bitmap.Save($buffer, [Drawing.Imaging.ImageFormat]::Png)
      if ($buffer.Length -le 5242880) { $png = $buffer.ToArray() }; $buffer.Dispose()
    }
    if ($png -and $request.image) { $result.image = [Convert]::ToBase64String($png) }
  }
  return $result
  } finally { if ($bitmap) { $bitmap.Dispose() } }
}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try { [Console]::WriteLine(((Read-Clipboard ($line | ConvertFrom-Json)) | ConvertTo-Json -Compress)) }
  catch { [Console]::WriteLine('{}') }
}
