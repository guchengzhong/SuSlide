"""Verify editable native theme colors in an owned WPS presentation."""
from pathlib import Path
import base64
import json
import shutil
import subprocess
root = Path(__file__).resolve().parent.parent
output = root / '.local/native-theme'; output.mkdir(parents=True, exist_ok=True)
generator = r'''
import {writeFileSync} from 'node:fs';import {applyBatch,defaultStyle,dependenciesFor,makeElement,newDeck,themes} from '@suslide/document';import {exportPptx} from './packages/pptx/src/index.ts';
const base=newDeck('native_theme','Native theme acceptance','slide');const elements=[makeElement({id:'heading',type:'text',text:'Native theme colors',geometry:{x:80,y:70,width:1100,height:80,rotation:0},style:{...defaultStyle,fontSizePt:36,bold:true}}),makeElement({id:'themed',type:'rect',geometry:{x:100,y:250,width:250,height:200,rotation:0},style:{...defaultStyle,theme:{fill:'accent',stroke:'accent'}}}),makeElement({id:'locked',type:'rect',locked:true,geometry:{x:500,y:250,width:250,height:200,rotation:0}}),makeElement({id:'custom',type:'rect',geometry:{x:900,y:250,width:250,height:200,rotation:0},style:{...defaultStyle,fill:'#A80012'}})];
const theme={...themes[3],fonts:{heading:'Arial',body:'Noto Sans CJK SC'}};const ops=[...elements.map(element=>({type:'addElement',slideId:'slide',element})),{type:'setTheme',theme}];const deck=applyBatch(base,{idempotencyKey:'native_theme',readSet:dependenciesFor(base,ops),ops}).deck;writeFileSync('.local/native-theme/source.pptx',await exportPptx(deck,new Map()));
'''
r = subprocess.run(['node', '--import', 'tsx', '--input-type=module', '--eval', generator], cwd=root, capture_output=True, text=True, timeout=30); assert r.returncode == 0, r.stderr
source = subprocess.check_output(['wslpath', '-w', str(output / 'source.pptx')], text=True).strip()
def powershell(source, artifact):
    (output / artifact).write_text(source)
    completed = subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', base64.b64encode(source.encode('utf-16-le')).decode()], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=90)
    assert completed.returncode == 0, completed.stderr
    result = json.loads(completed.stdout.strip())
    print(json.dumps(result, ensure_ascii=False), flush=True)
    return result
print('Opening isolated theme fixture in WPS…', flush=True)
first = powershell(r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Alerts=$null
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-native-theme-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null
$Input=Join-Path $Dir 'source.pptx';$Saved=Join-Path $Dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$Input,$true)
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1;$P=$App.Presentations.Open($Input,0,0,0);$S=$P.Slides.Item(1)
$Before=[int]$S.Shapes.Item('themed').Fill.ForeColor.RGB;$Locked=[int]$S.Shapes.Item('locked').Fill.ForeColor.RGB;$Custom=[int]$S.Shapes.Item('custom').Fill.ForeColor.RGB
if($Before -ne 0xFFA58A -or $Locked -ne 0xFFEEE7 -or $Custom -ne 0x1200A8){throw 'Incorrect native theme colors'}
$S.Export((Join-Path $Dir 'baseline.png'),'PNG',1280,720)
$S.Shapes.Item('heading').TextFrame.TextRange.Text='Editable native theme VERIFIED'
$P.SaveAs($Saved,24);$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';directory=$Dir;version=[string]$App.Version;before=$Before;locked=$Locked;custom=$Custom} -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message} -Compress}
finally{if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__SOURCE__', source.replace("'", "''")), 'open-save.ps1')
assert first['status'] == 'passed', first
directory = Path(subprocess.check_output(['wslpath', '-u', first['directory']], text=True).strip())
for filename in ['baseline.png', 'edited.pptx']: shutil.copy2(directory / filename, output / filename)
# WPS 12 exposes no modern ThemeColorScheme COM object. Change only the saved
# package palette, then reopen it in WPS to verify actual native references/rendering.
import re
import zipfile
with zipfile.ZipFile(output / 'edited.pptx') as original, zipfile.ZipFile(output / 'palette-changed.pptx', 'w', zipfile.ZIP_DEFLATED) as changed:
    for item in original.infolist():
        data = original.read(item.filename)
        if re.fullmatch(r'ppt/theme/theme\d+\.xml', item.filename):
            data = re.sub(rb'<a:accent1>[\s\S]*?</a:accent1>', b'<a:accent1><a:srgbClr val="E11D48"/></a:accent1>', data)
        changed.writestr(item, data)
changed_path = subprocess.check_output(['wslpath', '-w', str(output / 'palette-changed.pptx')], text=True).strip()
second = powershell(r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Alerts=$null
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1;$P=$App.Presentations.Open('__CHANGED__',-1,0,0);$S=$P.Slides.Item(1)
$After=[int]$S.Shapes.Item('themed').Fill.ForeColor.RGB
if($After -ne 0x481DE1){throw "Native theme reference lost after save/reopen: $After"}
if([int]$S.Shapes.Item('locked').Fill.ForeColor.RGB -ne 0xFFEEE7 -or [int]$S.Shapes.Item('custom').Fill.ForeColor.RGB -ne 0x1200A8){throw 'Locked/custom colors unexpectedly followed palette'}
if($S.Shapes.Item('heading').TextFrame.TextRange.Text -ne 'Editable native theme VERIFIED'){throw 'Editable text was lost'}
$S.Export('__PREVIEW__','PNG',1280,720);$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';after=$After;paletteMutation='OOXML palette only; WPS actual reopen/render'} -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';message=$_.Exception.Message} -Compress}
finally{if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__CHANGED__', changed_path.replace("'", "''")).replace('__PREVIEW__', (first['directory'] + '\\reopened.png').replace("'", "''")), 'reopen-palette.ps1')
result = {'openSave': first, 'reopenPalette': second}
(output / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
if (directory / 'reopened.png').exists(): shutil.copy2(directory / 'reopened.png', output / 'reopened.png')
assert second['status'] == 'passed', second
print('PASS: WPS native theme rendering, editable save, palette reference preservation on reopen', flush=True)
