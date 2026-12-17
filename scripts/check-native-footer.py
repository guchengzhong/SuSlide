"""Open an owned WPS presentation and verify native footer text and slide-number fields."""
from pathlib import Path
import base64
import json
import shutil
import subprocess
root = Path(__file__).resolve().parent.parent
output = root / '.local/native-footer'; output.mkdir(parents=True, exist_ok=True)
generator = r'''
import {writeFileSync} from 'node:fs';import {applyBatch,defaultFooter,dependenciesFor,makeElement,newDeck} from '@suslide/document';import {exportPptx} from './packages/pptx/src/index.ts';
const base=newDeck('native_footer','Native footer acceptance','first');const ops=[{type:'setFooter',footer:{...defaultFooter,text:'SuSlide footer',showSlideNumber:true}},{type:'addSlide',slideId:'body',name:'Body',elements:Array.from({length:30},(_,i)=>makeElement({id:`object_${i}`,type:'rect',geometry:{x:80+i*12,y:100,width:40,height:40,rotation:0}}))}];
const deck=applyBatch(base,{idempotencyKey:'footer',readSet:dependenciesFor(base,ops),ops}).deck;writeFileSync('.local/native-footer/source.pptx',await exportPptx(deck,new Map()));
'''
r = subprocess.run(['node', '--import', 'tsx', '--input-type=module', '--eval', generator], cwd=root, capture_output=True, text=True, timeout=30); assert r.returncode == 0, r.stderr
source = subprocess.check_output(['wslpath', '-w', str(output / 'source.pptx')], text=True).strip()
ps = r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Alerts=$null
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-native-footer-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null
$Input=Join-Path $Dir 'source.pptx';$Saved=Join-Path $Dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$Input,$true)
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1;$P=$App.Presentations.Open($Input,0,0,0)
if($P.Slides.Item(1).Shapes.Count -ne 0){throw 'First slide footer should be hidden'}
$S=$P.Slides.Item(2);if($S.Shapes.Count -ne 32){throw 'Missing native objects'}
$Text=$S.Shapes.Item('mappt_footer_body');$Number=$S.Shapes.Item('mappt_slideNumber_body');$Before=[string]$Number.TextFrame.TextRange.Text
if($Before -ne '2'){throw "Incorrect page number: $Before"}
$S.Export((Join-Path $Dir 'baseline.png'),'PNG',1280,720)
$Text.TextFrame.TextRange.Text='Editable footer VERIFIED';$S.MoveTo(1)
$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0)
$S=$P.Slides.Item(1);$After=[string]$S.Shapes.Item('mappt_slideNumber_body').TextFrame.TextRange.Text
if($After -ne '1'){throw "Native page field did not follow reorder: $After"}
if($S.Shapes.Item('mappt_footer_body').TextFrame.TextRange.Text -ne 'Editable footer VERIFIED'){throw 'Footer editing was not persisted'}
$S.Export((Join-Path $Dir 'reopened.png'),'PNG',1280,720);$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';directory=$Dir;version=[string]$App.Version;numberBefore=$Before;numberAfter=$After;shapeCount=32} -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message} -Compress}
finally{if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__SOURCE__', source.replace("'", "''"))
(output / 'check.ps1').write_text(ps)
print('Opening isolated footer fixture in WPS…', flush=True)
r = subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', base64.b64encode(ps.encode('utf-16-le')).decode()], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=90); assert r.returncode == 0, r.stderr
result = json.loads(r.stdout.strip()); (output / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
if result.get('directory'):
    directory = Path(subprocess.check_output(['wslpath', '-u', result['directory']], text=True).strip())
    for filename in ['baseline.png', 'reopened.png', 'edited.pptx']:
        if (directory / filename).exists(): shutil.copy2(directory / filename, output / filename)
print(json.dumps(result, ensure_ascii=False), flush=True)
assert result['status'] == 'passed', result
print('PASS: WPS editable footer, 30 user objects, native page field follows reorder/save/reopen', flush=True)
