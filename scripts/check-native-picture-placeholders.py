"""WPS eight layouts, native picture placeholders, original crop/contain, geometry and glue."""
from pathlib import Path
import base64
import json
import shutil
import struct
import subprocess
import zlib
from playwright.sync_api import sync_playwright
root = Path(__file__).resolve().parent.parent
out = root / '.local/native-picture-placeholders'; out.mkdir(parents=True, exist_ok=True)
colors = [(230,50,50,255),(40,190,90,255),(45,90,220,255)]
def chunk(n, d): return struct.pack('>I', len(d)) + n + d + struct.pack('>I', zlib.crc32(n + d) & 0xffffffff)
row = b'\0' + b''.join(bytes(colors[x // 100]) for x in range(300))
(out / 'bands.png').write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB',300,100,8,6,0,0,0)) + chunk(b'IDAT',zlib.compress(row * 100)) + chunk(b'IEND',b''))
generator = r'''
import {readFileSync,writeFileSync} from 'node:fs';import {applyBatch,dependenciesFor,layoutSlots,makeElement,newDeck} from '@suslide/document';import {exportPptx} from './packages/pptx/src/index.ts';
const base=newDeck('native_picture','Native picture placeholders','blank'),ops=[{type:'setLayout',slideId:'blank',layout:{type:'blank',slots:{}}}];
for(const name of Object.keys(layoutSlots).slice(1).filter(name=>name!=='data')){ops.push({type:'addSlide',slideId:name,name},{type:'applyLayout',slideId:name,layout:{type:name,slots:Object.fromEntries(layoutSlots[name].map(s=>[s.role,`${name}_${s.role}`]))}});}
for(const name of ['cropped','full','rotated']){ops.push({type:'addSlide',slideId:name,name},{type:'applyLayout',slideId:name,layout:{type:'picture',slots:{title:`${name}_title`,body:`${name}_body`,picture:`${name}_picture`}}},{type:'setImage',slideId:name,objectId:`${name}_picture`,image:{assetId:'bands',fit:'contain',crop:name==='full'?{x:0,y:0,width:1,height:1}:{x:1/3,y:0,width:1/3,height:1}}},{type:'setGeometry',slideId:name,objectId:`${name}_picture`,geometry:{x:200,y:180,width:600,height:300,rotation:name==='rotated'?30:0}});if(name==='rotated')ops.push({type:'setStyle',slideId:name,objectId:`${name}_picture`,style:{opacity:.5}});if(name==='cropped'){const line=makeElement({id:'glued_line',type:'line',connector:{start:{objectId:'cropped_picture',anchor:'right'},end:{x:1100,y:330},endArrow:true}});line.style.strokeWidth=2;ops.push({type:'addElement',slideId:name,element:line});}}
const deck=applyBatch(base,{idempotencyKey:'native_picture',readSet:dependenciesFor(base,ops),ops}).deck;writeFileSync('.local/native-picture-placeholders/source.pptx',await exportPptx(deck,new Map([['bands',{id:'bands',mime:'image/png',data:readFileSync('.local/native-picture-placeholders/bands.png')}]])));
'''
r = subprocess.run(['node','--import','tsx','--input-type=module','--eval',generator],cwd=root,capture_output=True,text=True,timeout=30); assert r.returncode == 0, r.stderr
source = subprocess.check_output(['wslpath','-w',str(out/'source.pptx')],text=True).strip()
ps = r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Alerts=$null
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-picture-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null
$Input=Join-Path $Dir 'source.pptx';$Saved=Join-Path $Dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$Input,$true)
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1;$P=$App.Presentations.Open($Input,0,0,0);$Counts=@();$Names=@()
foreach($i in 1..8){$S=$P.Slides.Item($i);$Counts+=[int]$S.Shapes.Placeholders.Count;$Names+=[string]$S.CustomLayout.Name}
if(($Counts -join ',') -ne '0,2,2,3,2,2,3,2'){throw "Incorrect native placeholder counts: $Counts"}
if(($Names -join ',') -ne 'SuSlide_blank,SuSlide_title,SuSlide_content,SuSlide_columns,SuSlide_agenda,SuSlide_section,SuSlide_picture,SuSlide_closing'){throw 'Native layout link changed'}
if($P.Slides.Item(7).Shapes.Item('picture_picture').PlaceholderFormat.Type -ne 18){throw 'Empty frame is not a native picture placeholder'}
$P.Slides.Item(7).Export((Join-Path $Dir 'empty.png'),'PNG',1280,720)
foreach($Case in @(@{Index=9;File='cropped.png'},@{Index=10;File='full.png'},@{Index=11;File='rotated.png'})){$P.Slides.Item($Case.Index).Export((Join-Path $Dir $Case.File),'PNG',1280,720)}
$S=$P.Slides.Item(9);$Pic=$S.Shapes.Item('cropped_picture');$C=$S.Shapes.Item('glued_line')
if($Pic.Type -ne 14 -or $Pic.PlaceholderFormat.Type -ne 18 -or -not $C.ConnectorFormat.BeginConnected){throw 'Native picture or outer frame glue missing'}
$Before=[double]$C.Left;$Pic.Left=$Pic.Left+20;$Pic.Width=$Pic.Width+10;$After=[double]$C.Left
if([math]::Abs($After-$Before-30) -gt .1){throw 'Connection did not follow picture move/resize'}
$S.Shapes.Item('cropped_title').TextFrame.TextRange.Text='Picture placeholder VERIFIED'
$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0);$S=$P.Slides.Item(9)
if($S.Shapes.Item('cropped_picture').PlaceholderFormat.Type -ne 18 -or $S.Shapes.Item('cropped_title').TextFrame.TextRange.Text -ne 'Picture placeholder VERIFIED' -or -not $S.Shapes.Item('glued_line').ConnectorFormat.BeginConnected){throw 'Native roles/content/glue lost on reopen'}
$S.Export((Join-Path $Dir 'cropped-reopened.png'),'PNG',1280,720);$P.Slides.Item(10).Export((Join-Path $Dir 'full-reopened.png'),'PNG',1280,720);$P.Slides.Item(11).Export((Join-Path $Dir 'rotated-reopened.png'),'PNG',1280,720)
$P.Close();$P=$null;ConvertTo-Json -InputObject @{status='passed';directory=$Dir;version=[string]$App.Version;layouts=$Names;counts=$Counts;connectorBefore=$Before;connectorAfter=$After} -Depth 4 -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message;line=$_.InvocationInfo.ScriptLineNumber} -Compress}
finally{if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__SOURCE__',source.replace("'","''"))
(out/'check.ps1').write_text(ps); print('Opening isolated picture placeholder cases in WPS…',flush=True)
r = subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-EncodedCommand',base64.b64encode(ps.encode('utf-16-le')).decode()],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=90); assert r.returncode == 0, r.stderr
result = json.loads(r.stdout.strip()); (out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
if result.get('directory'):
    source_dir=Path(subprocess.check_output(['wslpath','-u',result['directory']],text=True).strip())
    for filename in ['empty.png','cropped.png','full.png','rotated.png','cropped-reopened.png','full-reopened.png','rotated-reopened.png','edited.pptx']:
        if (source_dir/filename).exists(): shutil.copy2(source_dir/filename,out/filename)
print(json.dumps(result,ensure_ascii=False),flush=True); assert result['status']=='passed',result
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch(); page=browser.new_page()
    def pixels(filename, points):
        return page.evaluate('''({data,points})=>new Promise(resolve=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);resolve(points.map(([a,b])=>[...x.getImageData(a,b,1,1).data]));};i.src='data:image/png;base64,'+data;})''',{'data':base64.b64encode((out/filename).read_bytes()).decode(),'points':points})
    green=[40,190,90]; white=[255,255,255]
    for filename in ['cropped.png','cropped-reopened.png']:
        actual=pixels(filename,[[280,330],[550,330],[750,330]]); assert all(all(abs(a[i]-b[i])<=4 for i in range(3)) for a,b in zip(actual,[white,green,white])),(filename,actual)
    for filename in ['full.png','full-reopened.png']:
        actual=pixels(filename,[[500,200],[250,330],[500,330],[750,330],[500,460]]); assert all(all(abs(a[i]-b[i])<=4 for i in range(3)) for a,b in zip(actual,[white,[230,50,50],green,[45,90,220],white])),(filename,actual)
    for filename in ['rotated.png','rotated-reopened.png']:
        actual=pixels(filename,[[230,330],[500,330]]); assert all(all(abs(a[i]-b[i])<=4 for i in range(3)) for a,b in zip(actual,[white,[147,223,173]])),(filename,actual)
    blank=pixels('empty.png',[[900,400],[700,250],[1100,600]]); assert all(p[:3]==white for p in blank),blank
    browser.close()
result['pixels']='cropped ROI excludes source outside crop; contain padding, rotation/opacity and save/reopen verified'
(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
print('PASS: eight native layouts, empty/filled picture placeholders, cropped contain pixels, outer-frame glue, save/reopen',flush=True)
