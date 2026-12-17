"""Actual WPS native placeholder roles, empty slides, editing, layouts, save and reopen."""
from pathlib import Path
import base64
import json
import shutil
import subprocess
root = Path(__file__).resolve().parent.parent
output = root / '.local/native-layouts'; output.mkdir(parents=True, exist_ok=True)
generator = r'''
import {writeFileSync} from 'node:fs';import {applyBatch,dependenciesFor,layoutSlots,newDeck} from '@suslide/document';import {exportPptx} from './packages/pptx/src/index.ts';
const base=newDeck('native_layouts','Native layout acceptance','blank'),ops=[{type:'setLayout',slideId:'blank',layout:{type:'blank',slots:{}}}];
for(const type of ['title','content','columns']){const slots=Object.fromEntries(layoutSlots[type].map(s=>[s.role,`${type}_${s.role}`]));ops.push({type:'addSlide',slideId:type,name:type},{type:'applyLayout',slideId:type,layout:{type,slots}});}
ops.push({type:'setText',slideId:'content',objectId:'content_title',text:'Editable placeholder title'},{type:'setText',slideId:'content',objectId:'content_body',text:'Editable placeholder body'});
const deck=applyBatch(base,{idempotencyKey:'native_layouts',readSet:dependenciesFor(base,ops),ops}).deck;writeFileSync('.local/native-layouts/source.pptx',await exportPptx(deck,new Map()));
'''
r = subprocess.run(['node', '--import', 'tsx', '--input-type=module', '--eval', generator], cwd=root, capture_output=True, text=True, timeout=30); assert r.returncode == 0, r.stderr
source = subprocess.check_output(['wslpath', '-w', str(output / 'source.pptx')], text=True).strip()
ps = r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Alerts=$null
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-native-layouts-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null
$Input=Join-Path $Dir 'source.pptx';$Saved=Join-Path $Dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$Input,$true)
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1;$P=$App.Presentations.Open($Input,0,0,0)
$Counts=@();$Layouts=@();foreach($i in 1..4){$S=$P.Slides.Item($i);$Counts+=[int]$S.Shapes.Placeholders.Count;$Layouts+=[string]$S.CustomLayout.Name}
if(($Counts -join ',') -ne '0,2,2,3'){throw "Objects are not native placeholders: $Counts"}
if(($Layouts -join ',') -ne 'SuSlide_blank,SuSlide_title,SuSlide_content,SuSlide_columns'){throw "Incorrect native layout links: $Layouts"}
$Title=$P.Slides.Item(3).Shapes.Item('content_title');$Body=$P.Slides.Item(3).Shapes.Item('content_body')
if($Title.Type -ne 14 -or $Title.PlaceholderFormat.Type -ne 1 -or $Body.PlaceholderFormat.Type -ne 2){throw 'Incorrect placeholder types'}
$P.Slides.Item(2).Export((Join-Path $Dir 'empty-title.png'),'PNG',1280,720)
$Title.TextFrame.TextRange.Text='Native title VERIFIED';$Body.TextFrame.TextRange.Text='Native body VERIFIED'
$P.Slides.Item(3).Export((Join-Path $Dir 'baseline.png'),'PNG',1280,720)
$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0)
if($P.Slides.Item(3).Shapes.Placeholders.Count -ne 2 -or $P.Slides.Item(3).Shapes.Item('content_body').TextFrame.TextRange.Text -ne 'Native body VERIFIED'){throw 'Placeholder editing or roles lost after reopen'}
$P.Slides.Item(3).Export((Join-Path $Dir 'reopened.png'),'PNG',1280,720);$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';directory=$Dir;version=[string]$App.Version;counts=$Counts;layouts=$Layouts} -Depth 4 -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message;line=$_.InvocationInfo.ScriptLineNumber} -Compress}
finally{if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__SOURCE__', source.replace("'", "''"))
(output / 'check.ps1').write_text(ps); print('Opening isolated native layout fixture in WPS…', flush=True)
r = subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', base64.b64encode(ps.encode('utf-16-le')).decode()], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=90); assert r.returncode == 0, r.stderr
result = json.loads(r.stdout.strip()); (output / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
if result.get('directory'):
    directory = Path(subprocess.check_output(['wslpath', '-u', result['directory']], text=True).strip())
    for filename in ['empty-title.png', 'baseline.png', 'reopened.png', 'edited.pptx']:
        if (directory / filename).exists(): shutil.copy2(directory / filename, output / filename)
print(json.dumps(result, ensure_ascii=False), flush=True); assert result['status'] == 'passed', result
print('PASS: WPS native layouts/placeholders, editing, save and reopen', flush=True)
from playwright.sync_api import sync_playwright
with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    page = browser.new_page()
    nonwhite = page.evaluate('''data=>new Promise(resolve=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);const v=x.getImageData(0,0,c.width,c.height).data;let n=0;for(let j=0;j<v.length;j+=4)if(v[j]<250||v[j+1]<250||v[j+2]<250)n++;resolve(n)};i.src='data:image/png;base64,'+data;})''', base64.b64encode((output / 'empty-title.png').read_bytes()).decode())
    assert nonwhite == 0, ('Native empty placeholders rendered unexpected content', nonwhite)
    browser.close()
result['emptyPlaceholderPixels'] = 'actual WPS export is blank; no editing prompts'
(output / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
print('PASS: empty placeholders do not render editing prompts in native output', flush=True)
