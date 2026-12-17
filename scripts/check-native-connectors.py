"""Open owned PPTX copies in installed WPS; verify native glue survives moving and reopening."""
from pathlib import Path
import base64
import json
import shutil
import subprocess

root = Path(__file__).resolve().parent.parent
output = root / '.local/native-connectors'; output.mkdir(parents=True, exist_ok=True)
generator = r'''
import {writeFileSync} from 'node:fs';
import {applyBatch,dependenciesFor,makeElement,newDeck} from '@suslide/document';
import {exportPptx} from './packages/pptx/src/index.ts';
const empty=newDeck('native_connectors','Native connector acceptance','slide');
const elements=[makeElement({id:'round',name:'Round rectangle',type:'roundRect',geometry:{x:100,y:100,width:200,height:100,rotation:0}}),makeElement({id:'triangle',type:'triangle',geometry:{x:600,y:300,width:200,height:100,rotation:0}}),makeElement({id:'ellipse',type:'ellipse',geometry:{x:100,y:450,width:200,height:100,rotation:0}}),makeElement({id:'image',type:'image',assetId:'asset',image:{crop:{x:0,y:0,width:1,height:1},fit:'contain'},geometry:{x:900,y:100,width:100,height:200,rotation:0}}),makeElement({id:'line',type:'line',connector:{start:{objectId:'round',anchor:'right'},end:{objectId:'triangle',anchor:'left'},endArrow:true}}),makeElement({id:'image_line',type:'line',connector:{start:{objectId:'ellipse',anchor:'left'},end:{objectId:'image',anchor:'bottom'},endArrow:false}}),makeElement({id:'free',type:'line',connector:{start:{x:900,y:550},end:{x:700,y:500},endArrow:true}})];
for(const e of elements){if(e.type==='line')e.style={...e.style,strokeWidth:3,stroke:'#C5532F'};}
const ops=elements.map(element=>({type:'addElement',slideId:'slide',element}));
const deck=applyBatch(empty,{idempotencyKey:'native_lines',readSet:dependenciesFor(empty,ops),ops}).deck;
const data=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==','base64');
writeFileSync('.local/native-connectors/source.pptx',await exportPptx(deck,new Map([['asset',{id:'asset',mime:'image/png',data}]])));
'''
r = subprocess.run(['node', '--import', 'tsx', '--input-type=module', '--eval', generator], cwd=root, capture_output=True, text=True, timeout=30)
assert r.returncode == 0, r.stderr
source = subprocess.check_output(['wslpath', '-w', str(output / 'source.pptx')], text=True).strip()
ps = r'''
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding
$ErrorActionPreference="Stop"
$Dir=Join-Path ([IO.Path]::GetTempPath()) ("suslide-native-connectors-"+[guid]::NewGuid().ToString("N"));[IO.Directory]::CreateDirectory($Dir)|Out-Null
$Input=Join-Path $Dir "source.pptx";$Saved=Join-Path $Dir "edited.pptx"
[IO.File]::Copy('__SOURCE__',$Input,$true)
$App=$null;$P=$null;$Alerts=$null
function Describe($C){return @{name=[string]$C.Name;left=[double]$C.Left;top=[double]$C.Top;width=[double]$C.Width;height=[double]$C.Height;begin=[bool]$C.ConnectorFormat.BeginConnected;end=[bool]$C.ConnectorFormat.EndConnected}}
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1
$P=$App.Presentations.Open($Input,0,0,0);$S=$P.Slides.Item(1);$C=$S.Shapes.Item('line');$ImageLine=$S.Shapes.Item('image_line');$Free=$S.Shapes.Item('free')
if(-not $C.ConnectorFormat.BeginConnected -or -not $C.ConnectorFormat.EndConnected){throw "Native glue missing"}
if($C.ConnectorFormat.BeginConnectedShape.Name -ne 'round' -or $C.ConnectorFormat.EndConnectedShape.Name -ne 'triangle'){throw "Wrong glue target"}
if($C.ConnectorFormat.BeginConnectionSite -ne 4 -or $C.ConnectorFormat.EndConnectionSite -ne 2){throw "Wrong rectangle/triangle sites"}
if($ImageLine.ConnectorFormat.BeginConnectionSite -ne 3 -or $ImageLine.ConnectorFormat.EndConnectionSite -ne 3){throw "Wrong ellipse/image sites"}
if($ImageLine.ConnectorFormat.EndConnectedShape.Name -ne 'Image frame bounds'){throw "Image glue targets inner picture"}
if($Free.ConnectorFormat.BeginConnected -or $Free.ConnectorFormat.EndConnected){throw "Free line unexpectedly connected"}
$Before=Describe $C;$ImageBefore=Describe $ImageLine
$S.Export((Join-Path $Dir 'baseline.png'),'PNG',1280,720)
$Round=$S.Shapes.Item('round');$Round.Left=$Round.Left+60;$Round.Top=$Round.Top+30
$Frame=$S.Shapes.Item('image frame');$Frame.Left=$Frame.Left+45
$After=Describe $C;$ImageAfter=Describe $ImageLine
if([math]::Abs($After.left-($Before.left+60)) -gt .1 -or [math]::Abs($After.top-($Before.top+30)) -gt .1){throw "Connector did not follow moved shape"}
if([math]::Abs($ImageAfter.width-($ImageBefore.width+45)) -gt .1){throw "Connector did not follow moved image frame"}
$P.SaveAs($Saved,24);$P.Close();$P=$null
$P=$App.Presentations.Open($Saved,-1,0,0);$S=$P.Slides.Item(1);$C=$S.Shapes.Item('line');$AfterReopen=Describe $C
if(-not $AfterReopen.begin -or -not $AfterReopen.end -or [math]::Abs($AfterReopen.left-$After.left) -gt .1){throw "Connection lost on save/reopen"}
$S.Export((Join-Path $Dir 'reopened.png'),'PNG',1280,720)
$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';version=[string]$App.Version;directory=$Dir;before=$Before;after=$After;reopened=$AfterReopen;imageBefore=$ImageBefore;imageAfter=$ImageAfter} -Depth 6 -Compress
} catch {ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message} -Compress}
finally{if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__SOURCE__', source.replace("'", "''"))
(output / 'check.ps1').write_text(ps)
print('Opening isolated native connector fixture in WPS…', flush=True)
r = subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', base64.b64encode(ps.encode('utf-16-le')).decode()], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=90)
assert r.returncode == 0, r.stderr
result = json.loads(r.stdout.strip()); (output / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
if result.get('directory'):
    directory = Path(subprocess.check_output(['wslpath', '-u', result['directory']], text=True).strip())
    for filename in ['baseline.png', 'reopened.png', 'edited.pptx']:
        if (directory / filename).exists(): shutil.copy2(directory / filename, output / filename)
print(json.dumps(result, ensure_ascii=False), flush=True)
assert result['status'] == 'passed', result
print('PASS: WPS native connections, image frame glue, target move, save and reopen', flush=True)
