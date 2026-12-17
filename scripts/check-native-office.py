"""Optional WSL acceptance using installed Windows PowerPoint and WPS COM servers."""
from pathlib import Path
import argparse
import base64
import json
import shutil
import struct
import subprocess
import zlib
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser(); parser.add_argument('--apps', nargs='+', choices=['powerpoint', 'wps'], default=['powerpoint', 'wps']); args = parser.parse_args()
output = root / '.local/native-office'
output.mkdir(parents=True, exist_ok=True)
def png():
    colors = [(230, 50, 50, 255), (40, 190, 90, 255), (45, 90, 220, 255)]
    row = b'\0' + b''.join(bytes(colors[x // 100]) for x in range(300))
    def chunk(name, data): return struct.pack('>I', len(data)) + name + data + struct.pack('>I', zlib.crc32(name + data) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 300, 100, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(row * 100)) + chunk(b'IEND', b'')
(output / 'bands.png').write_bytes(png())
generator = r'''
import {readFileSync,writeFileSync} from 'node:fs';
import {applyBatch,dependenciesFor,makeElement,newDeck,fullCrop} from '@suslide/document';
import {exportPptx} from './packages/pptx/src/index.ts';
const empty=newDeck('native_fixture','Native image acceptance','slide');
const ops=[];
for(const [i,fit] of ['contain','cover','stretch'].entries()){
const x=80+i*390;
ops.push({type:'addElement',slideId:'slide',element:makeElement({id:`label_${fit}`,type:'text',text:fit.toUpperCase(),geometry:{x,y:115,width:300,height:50,rotation:0}})});
const picture=makeElement({id:`image_${fit}`,type:'image',assetId:'bands',image:{fit,crop:fit==='stretch'?{x:0,y:0,width:1/3,height:1}:fullCrop},geometry:{x,y:180,width:300,height:300,rotation:fit==='stretch'?30:0}});if(fit==='stretch')picture.style.opacity=.5;
ops.push({type:'addElement',slideId:'slide',element:picture});
}
ops.push({type:'groupElements',slideId:'slide',groupId:'native_group',name:'Editable native group',objectIds:['label_stretch','image_stretch']});
ops.push({type:'addSlide',slideId:'cropped',name:'Cropped contain',elements:[makeElement({id:'cropped_contain',type:'image',assetId:'bands',image:{fit:'contain',crop:{x:1/3,y:0,width:1/3,height:1}},geometry:{x:200,y:180,width:600,height:300,rotation:0}})]});
const deck=applyBatch(empty,{idempotencyKey:'native',readSet:dependenciesFor(empty,ops),ops}).deck;
writeFileSync('.local/native-office/source.pptx',await exportPptx(deck,new Map([['bands',{id:'bands',mime:'image/png',data:readFileSync('.local/native-office/bands.png')}]])));
'''
generated = subprocess.run(['node', '--import', 'tsx', '--input-type=module', '--eval', generator], cwd=root, capture_output=True, text=True, timeout=30)
assert generated.returncode == 0, generated.stderr
source = subprocess.check_output(['wslpath', '-w', str(output / 'source.pptx')], text=True).strip()
ps = r'''
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding
$ErrorActionPreference = "Stop"
$Source = '__SOURCE__'
$Results = @()
$Enabled = @(__APPS__)
foreach ($Case in @(@{Name="powerpoint";ProgId="PowerPoint.Application"},@{Name="wps";ProgId="KWPP.Application"})) {
  if($Enabled -notcontains $Case.Name) { continue }
  if (-not [type]::GetTypeFromProgID($Case.ProgId)) { $Results += @{app=$Case.Name;status="unavailable"}; continue }
  $Directory = Join-Path ([IO.Path]::GetTempPath()) ("suslide-native-"+[guid]::NewGuid().ToString("N"))
  [IO.Directory]::CreateDirectory($Directory) | Out-Null
  $InputFile = Join-Path $Directory "source.pptx"; $SavedFile = Join-Path $Directory "edited.pptx"; $Preview = Join-Path $Directory "baseline.png"; $SecondPreview = Join-Path $Directory "cropped-contain.png"; $ReopenedPreview = Join-Path $Directory "cropped-reopened.png"
  [IO.File]::Copy($Source,$InputFile,$true)
  $App=$null; $Presentation=$null; $SavedAlerts=$null
  try {
    $App=New-Object -ComObject $Case.ProgId
    $Version=[string]$App.Version
    try { $SavedAlerts=$App.DisplayAlerts; $App.DisplayAlerts=1 } catch {}
    $Presentation=$App.Presentations.Open($InputFile,-1,0,0)
    $Presentation.Slides.Item(1).Export($Preview,"PNG",1280,720)
    $Presentation.Slides.Item(2).Export($SecondPreview,"PNG",1280,720)
    $Presentation.SaveCopyAs($SavedFile,24)
    $Presentation.Close(); $Presentation=$null
    $Presentation=$App.Presentations.Open($SavedFile,0,0,0)
    $Pictures=New-Object System.Collections.ArrayList; $Texts=New-Object System.Collections.ArrayList; $Groups=New-Object System.Collections.ArrayList
    function Visit-Shapes($Shapes) {
      for($Index=1;$Index -le $Shapes.Count;$Index++) {
        $Shape=$Shapes.Item($Index)
        if($Shape.Type -eq 6) { [void]$Groups.Add($Shape.Name); Visit-Shapes $Shape.GroupItems }
        elseif($Shape.Type -eq 13) { [void]$Pictures.Add($Shape) }
        elseif($Shape.HasTextFrame -and $Shape.TextFrame.HasText) { [void]$Texts.Add($Shape) }
      }
    }
    Visit-Shapes $Presentation.Slides.Item(1).Shapes
    if($Pictures.Count -ne 3 -or $Groups.Count -ne 2) { throw "Native pictures or groups were flattened" }
    foreach($Text in $Texts) { $Text.TextFrame.TextRange.Text = $Text.TextFrame.TextRange.Text + " VERIFIED" }
    $Picture=$Pictures | Where-Object {$_.Name -eq "image_contain"} | Select-Object -First 1
    if(-not $Picture) { throw "Native picture identity missing" }
    $Before=[double]$Picture.PictureFormat.CropLeft; $Picture.PictureFormat.CropLeft=$Before+1
    $Presentation.Save(); $Presentation.Close(); $Presentation=$null
    $Presentation=$App.Presentations.Open($SavedFile,-1,0,0)
    $Presentation.Slides.Item(2).Export($ReopenedPreview,"PNG",1280,720)
    $Pictures.Clear(); $Texts.Clear(); $Groups.Clear(); Visit-Shapes $Presentation.Slides.Item(1).Shapes
    $Picture=$Pictures | Where-Object {$_.Name -eq "image_contain"} | Select-Object -First 1
    $After=[double]$Picture.PictureFormat.CropLeft
    if([math]::Abs($After-($Before+1)) -gt 0.05) { throw "Picture crop edit was not persisted" }
    if($Pictures.Count -ne 3 -or $Groups.Count -ne 2 -or @($Texts | Where-Object {$_.TextFrame.TextRange.Text -like "*VERIFIED*"}).Count -ne 3) { throw "Edited native content did not survive reopen" }
    $Presentation.Close(); $Presentation=$null
    $Results += @{app=$Case.Name;status="passed";version=$Version;directory=$Directory;pictures=$Pictures.Count;groups=$Groups.Count;texts=$Texts.Count;cropBefore=$Before;cropAfter=$After}
  } catch { $Results += @{app=$Case.Name;status="failed";message=$_.Exception.Message;directory=$Directory} }
  finally {
    if($Presentation) { try {$Presentation.Close()} catch {} }
    if($App -and $null -ne $SavedAlerts) { try {$App.DisplayAlerts=$SavedAlerts} catch {} }
    # Never quit an application instance that may also contain the user's presentations.
    if($App) {[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}
  }
}
ConvertTo-Json -InputObject @($Results) -Depth 6 -Compress
'''.replace('__SOURCE__', source.replace("'", "''")).replace('__APPS__', ','.join('"' + name + '"' for name in args.apps))
(output / 'check-native.ps1').write_text(ps)
encoded = base64.b64encode(ps.encode('utf-16-le')).decode()
print('Opening isolated test copies in ' + ', '.join(args.apps) + '…', flush=True)
completed = subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=120)
assert completed.returncode == 0, completed.stderr
results = json.loads(completed.stdout.strip())
report = output / ('result-' + '-'.join(args.apps) + '.json')
report.write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n')
for result in results:
    if 'directory' in result:
        directory = Path(subprocess.check_output(['wslpath', '-u', result['directory']], text=True).strip())
        destination = output / result['app']; destination.mkdir(exist_ok=True)
        for filename in ['baseline.png', 'edited.pptx', 'cropped-contain.png', 'cropped-reopened.png']:
            if (directory / filename).exists(): shutil.copy2(directory / filename, destination / filename)
    print(json.dumps(result, ensure_ascii=False), flush=True)

with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    page = browser.new_page()
    for result in results:
        if result['status'] != 'passed': continue
        data = base64.b64encode((output / result['app'] / 'baseline.png').read_bytes()).decode()
        pixels = page.evaluate('''data=>new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);const points=[[230,200],[230,330],[500,210],[1010,330]];resolve({width:i.width,height:i.height,pixels:points.map(([a,b])=>[...x.getImageData(a,b,1,1).data])});};i.onerror=reject;i.src='data:image/png;base64,'+data;})''', data)
        expected = [[255,255,255],[40,190,90],[40,190,90],[243,153,153]]
        if pixels['width'] != 1280 or pixels['height'] != 720 or not all(all(abs(actual[i] - color[i]) <= 4 for i in range(3)) for actual, color in zip(pixels['pixels'], expected)):
            result['status'] = 'failed'; result['message'] = 'Native image pixels differ'; result['actualPixels'] = pixels
            report.write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n')
            raise AssertionError((result['app'], pixels))
        result['pixels'] = 'contain padding, cover crop and manual crop verified'
        for filename in ['cropped-contain.png', 'cropped-reopened.png']:
            data = base64.b64encode((output / result['app'] / filename).read_bytes()).decode()
            colors = page.evaluate('''data=>new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);resolve([[220,330],[500,330],[780,330]].map(([a,b])=>[...x.getImageData(a,b,1,1).data]));};i.onerror=reject;i.src='data:image/png;base64,'+data;})''', data)
            assert all(all(abs(actual[i] - color[i]) <= 4 for i in range(3)) for actual, color in zip(colors, [[255,255,255],[40,190,90],[255,255,255]])), (result['app'], filename, colors)
        result['croppedContain'] = 'excluded source pixels stay hidden before and after save'
        print('PASS:', result['app'], result['version'], 'native image pixels and editable save/reopen', flush=True)
    browser.close()
report.write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n')
assert all(result['status'] == 'passed' for result in results), results
print('Native Office checks complete:', len(results), flush=True)
