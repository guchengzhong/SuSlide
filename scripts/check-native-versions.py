"""WPS editing/save/reopen of the actual browser-exported restored version copy."""
from pathlib import Path
import base64
import json
import shutil
import subprocess
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parent.parent
source_file=root/'.local/versions-restored-browser.pptx'
assert source_file.exists(),'Run scripts/check-versions.py first to create the restored copy export.'
out=root/'.local/native-versions';out.mkdir(parents=True,exist_ok=True)
source=subprocess.check_output(['wslpath','-w',str(source_file)],text=True).strip()
ps=r'''
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding
$ErrorActionPreference='Stop';$App=$null;$P=$null;$Workbook=$null;$Alerts=$null
$Dir=Join-Path ([IO.Path]::GetTempPath()) ('suslide-native-versions-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($Dir)|Out-Null
$Input=Join-Path $Dir 'restored.pptx';$Saved=Join-Path $Dir 'edited.pptx';[IO.File]::Copy('__SOURCE__',$Input,$true)
try{
$App=New-Object -ComObject KWPP.Application;$Alerts=$App.DisplayAlerts;$App.DisplayAlerts=1;$P=$App.Presentations.Open($Input,0,0,0)
if($P.Slides.Count -ne 2){throw 'Restored pages missing'};$S=$P.Slides.Item(1);$Group=$S.Shapes.Item('history_group');$Table=$S.Shapes.Item('history_table');$Chart=$S.Shapes.Item('history_chart')
if($Group.Type -ne 6 -or $Table.HasTable -ne -1 -or $Chart.HasChart -ne -1){throw 'Restored copy lost native group/table/chart'}
if($Group.GroupItems.Item('history_title').TextFrame.TextRange.Text -ne '副本后续编辑' -or $Table.Table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '009'){throw 'Browser-restored text/cell edits lost'}
$Values=@($Chart.Chart.SeriesCollection(1).Values);if([double]$Values[0] -ne 100){throw 'Restored chart values lost'}
$S.Export((Join-Path $Dir 'baseline.png'),'PNG',1280,720)
$Group.GroupItems.Item('history_title').TextFrame.TextRange.Text='Version copy VERIFIED';$Table.Table.Cell(2,2).Shape.TextFrame.TextRange.Text='010'
$Chart.Chart.ChartData.Activate();$Workbook=$Chart.Chart.ChartData.Workbook;$Workbook.Worksheets.Item(1).Range('B2').Value2=123;$Workbook.Close($true);$Workbook=$null
$P.SaveAs($Saved,24);$P.Close();$P=$null;$P=$App.Presentations.Open($Saved,-1,0,0);$S=$P.Slides.Item(1)
if($S.Shapes.Item('history_group').GroupItems.Item('history_title').TextFrame.TextRange.Text -ne 'Version copy VERIFIED' -or $S.Shapes.Item('history_table').Table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '010'){throw 'Native text/table edits lost on reopen'}
$Values=@($S.Shapes.Item('history_chart').Chart.SeriesCollection(1).Values);if([double]$Values[0] -ne 123 -or $P.Slides.Count -ne 2){throw 'Native chart/page edits lost on reopen'}
$S.Export((Join-Path $Dir 'reopened.png'),'PNG',1280,720);$P.Close();$P=$null
ConvertTo-Json -InputObject @{status='passed';directory=$Dir;version=[string]$App.Version;pages=2;chartValue=123;tableValue='010'} -Compress
}catch{ConvertTo-Json -InputObject @{status='failed';directory=$Dir;message=$_.Exception.Message} -Compress}
finally{if($Workbook){try{$Workbook.Close($true)}catch{}};if($P){try{$P.Close()}catch{}};if($App){if($null -ne $Alerts){try{$App.DisplayAlerts=$Alerts}catch{}};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($App)}}
'''.replace('__SOURCE__',source.replace("'","''"))
(out/'check.ps1').write_text(ps);print('Opening actual restored-copy export in WPS…',flush=True)
r=subprocess.run(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-EncodedCommand',base64.b64encode(ps.encode('utf-16-le')).decode()],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=90);assert r.returncode==0,r.stderr
result=json.loads(r.stdout.strip());(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
if result.get('directory'):
    src=Path(subprocess.check_output(['wslpath','-u',result['directory']],text=True).strip())
    for name in ['baseline.png','reopened.png','edited.pptx']:
        if (src/name).exists():shutil.copy2(src/name,out/name)
print(json.dumps(result,ensure_ascii=False),flush=True);assert result['status']=='passed',result
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch();p=browser.new_page()
    for name in ['baseline.png','reopened.png']:
        counts=p.evaluate('''data=>new Promise(resolve=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);const d=x.getImageData(0,0,c.width,c.height).data;let blue=0,red=0,ink=0;for(let j=0;j<d.length;j+=4){if(Math.abs(d[j]-83)<5&&Math.abs(d[j+1]-111)<5&&Math.abs(d[j+2]-231)<5)blue++;if(Math.abs(d[j]-230)<5&&Math.abs(d[j+1]-50)<5&&Math.abs(d[j+2]-50)<5)red++;if(d[j]<70&&d[j+1]<80&&d[j+2]<110)ink++;}resolve({blue,red,ink});};i.src='data:image/png;base64,'+data;})''',base64.b64encode((out/name).read_bytes()).decode())
        assert counts['blue']>100 and counts['ink']>200,(name,counts)
        centers=p.evaluate('''data=>new Promise(resolve=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);resolve([1060,1100,1140].map(a=>[...x.getImageData(a,125,1,1).data]));};i.src='data:image/png;base64,'+data;})''',base64.b64encode((out/name).read_bytes()).decode())
        # WPS interpolates this three-pixel fixture; verify the original pixel centers.
        expected=[[230,50,50],[40,190,90],[45,90,220]]
        assert all(all(abs(a[i]-b[i])<=8 for i in range(3)) for a,b in zip(centers,expected)),(name,centers)
    browser.close()
result['pixels']='Restored original image, native table/chart colors and visible text preserved through native editing/save'
(out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n');print('PASS: WPS restored copy group/text, native table, embedded chart data, image pixels and reopen',flush=True)
