"""Actual WPS shared-logo output: original image, contain padding, opacity, native edit/save."""
from pathlib import Path
import base64
import json
import shutil
import struct
import subprocess
import zlib
from playwright.sync_api import sync_playwright
root = Path(__file__).resolve().parent.parent
out = root / '.local/native-logo'; out.mkdir(parents=True, exist_ok=True)
def chunk(n, d): return struct.pack('>I',len(d))+n+d+struct.pack('>I',zlib.crc32(n+d)&0xffffffff)
row=b'\0'+b''.join(bytes([(230,50,50,255),(40,190,90,255),(45,90,220,255)][x//100]) for x in range(300))
(out/'logo.png').write_bytes(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',300,100,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(row*100))+chunk(b'IEND',b''))
js=r'''
import {readFileSync,writeFileSync} from 'node:fs';import {applyBatch,defaultLogoBox,dependenciesFor,makeElement,newDeck} from '@suslide/document';import {exportPptx} from './packages/pptx/src/index.ts';
const base=newDeck('native_logo','Native Logo acceptance','first'),ops=[{type:'setLogo',logo:{assetId:'brand',box:defaultLogoBox,opacity:.5,showOnFirstSlide:false}},{type:'addElement',slideId:'first',element:makeElement({id:'body_first',type:'text',text:'Cover without logo'})},{type:'addSlide',slideId:'second',name:'Body',elements:[makeElement({id:'body_second',type:'text',text:'Shared Logo'})]}];const deck=applyBatch(base,{idempotencyKey:'logo',readSet:dependenciesFor(base,ops),ops}).deck;writeFileSync('.local/native-logo/source.pptx',await exportPptx(deck,new Map([['brand',{id:'brand',mime:'image/png',data:readFileSync('.local/native-logo/logo.png')}]])));
'''
r=subprocess.run(['node','--import','tsx','--input-type=module','--eval',js],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr
source=subprocess.check_output(['wslpath','-w',str(out/'source.pptx')],text=True).strip()
ps=r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Alerts=$null
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-native-logo-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null
$Input=Join-Path $Dir 'source.pptx';$Saved=Join-Path $Dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$Input,$true)
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1;$P=$App.Presentations.Open($Input,0,0,0)
if($P.Slides.Item(1).Shapes.Count -ne 1){throw 'Logo should be absent on first slide'}
$P.Slides.Item(1).Export((Join-Path $Dir 'cover.png'),'PNG',1280,720)
$S=$P.Slides.Item(2);$Frame=$S.Shapes.Item('mappt_logo_second frame');if($Frame.Type -ne 6 -or $Frame.GroupItems.Item(2).Type -ne 13){throw 'Logo is not an editable native picture/frame'}
$S.Export((Join-Path $Dir 'baseline.png'),'PNG',1280,720);$Before=[double]$Frame.Left;$Frame.Left=$Before-30
$S.Shapes.Item('body_second').TextFrame.TextRange.Text='Logo VERIFIED'
$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0);$S=$P.Slides.Item(2);$Frame=$S.Shapes.Item('mappt_logo_second frame')
if([math]::Abs([double]$Frame.Left-$Before+30) -gt .1 -or $Frame.GroupItems.Item(2).Type -ne 13 -or $S.Shapes.Item('body_second').TextFrame.TextRange.Text -ne 'Logo VERIFIED'){throw 'Native Logo/body edit was lost on save/reopen'}
$S.Export((Join-Path $Dir 'reopened.png'),'PNG',1280,720);$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';directory=$Dir;version=[string]$App.Version;leftBefore=$Before;leftAfter=$Before-30} -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message} -Compress}
finally{if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__SOURCE__',source.replace("'","''"))
(out/'check.ps1').write_text(ps);print('Opening owned Logo fixture in WPS…',flush=True)
r=subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-EncodedCommand',base64.b64encode(ps.encode('utf-16-le')).decode()],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=90);assert r.returncode==0,r.stderr
result=json.loads(r.stdout.strip());(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
if result.get('directory'):
    src=Path(subprocess.check_output(['wslpath','-u',result['directory']],text=True).strip())
    for f in ['cover.png','baseline.png','reopened.png','edited.pptx']:
        if (src/f).exists():shutil.copy2(src/f,out/f)
print(json.dumps(result,ensure_ascii=False),flush=True);assert result['status']=='passed',result
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch();p=browser.new_page()
    for name,shift in [('baseline.png',0),('reopened.png',-40)]:
        actual=p.evaluate('''({data,points})=>new Promise(resolve=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);resolve(points.map(([a,b])=>[...x.getImageData(a,b,1,1).data]));};i.src='data:image/png;base64,'+data;})''',{'data':base64.b64encode((out/name).read_bytes()).decode(),'points':[[1090+shift,48],[1140+shift,48],[1190+shift,48],[1140+shift,25]]})
        expected=[[243,153,153],[148,223,173],[150,173,238],[255,255,255]];assert all(all(abs(a[i]-b[i])<=4 for i in range(3)) for a,b in zip(actual,expected)),(name,actual)
    browser.close()
result['pixels']='complete original Logo, contain padding and opacity verified before/after native edit/save'
(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n');print('PASS: WPS native Logo image, padding/opacity, hidden cover, native edit and reopen',flush=True)
