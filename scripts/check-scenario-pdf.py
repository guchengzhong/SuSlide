"""PDFium opens every page of all three accepted scenarios; no private notes enter PDF."""
from pathlib import Path
import json
import subprocess
import urllib.request
import pypdfium2 as pdfium
from PIL import ImageChops, ImageStat

root=Path(__file__).resolve().parent.parent;out=root/'.local/scenarios/pdf';out.mkdir(parents=True,exist_ok=True);manifest=json.loads((root/'.local/scenarios/result.json').read_text());env=dict(line.split('=',1) for line in (root/'.env').read_text().splitlines() if '=' in line);opener=urllib.request.build_opener(urllib.request.ProxyHandler({}));checks=[]
for e in manifest['examples']:
    req=urllib.request.Request(f'http://127.0.0.1:3001/api/decks/{e["deckId"]}/export.pdf',headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN']});response=opener.open(req,timeout=60);data=response.read();assert response.headers['Content-Type'].startswith('application/pdf');file=out/(e['key']+'.pdf');file.write_bytes(data);doc=pdfium.PdfDocument(file);assert len(doc)==3
    pages=[]
    for i,page in enumerate(doc):
        assert tuple(page.get_size())==(960,540);assert page.get_textpage().get_text_bounded().strip();bitmap=page.render(scale=2);image=bitmap.to_pil().convert('RGB');assert sum(ImageStat.Stat(image).stddev)>15;image.save(out/f'{e["key"]}-{i+1}.png');pages.append(image);bitmap.close();page.close()
    doc.close()
    # Notes are outside the page renderer: changing only notes must not change PDF pixels.
    script="import fs from'node:fs';import{exportPdf}from'./apps/api/src/pdf.ts';import{pool}from'./apps/api/src/store.ts';const[id,file]=process.argv.slice(1),d=(await pool.query('SELECT state FROM decks WHERE id=$1',[id])).rows[0].state;for(const s of d.slides)s.notes='PRIVATE_NOTE_MUST_NOT_BE_PUBLIC';fs.writeFileSync(file,await exportPdf(d));await pool.end();"
    changed=out/(e['key']+'-different-notes.pdf');r=subprocess.run(['node','--env-file=.env','--import','tsx','--input-type=module','--eval',script,e['deckId'],str(changed)],cwd=root,capture_output=True,text=True,timeout=45);assert r.returncode==0,'Alternate notes export failed';other=pdfium.PdfDocument(changed)
    for i,page in enumerate(other):
        bitmap=page.render(scale=2);image=bitmap.to_pil().convert('RGB');assert ImageChops.difference(pages[i],image).getbbox() is None;bitmap.close();page.close()
    other.close();label=e['key']+'：PDFium 打开三页 PDF，改变备注不影响任何页面像素';checks.append(label);print('PASS:',label,flush=True)
(out/'result.json').write_text(json.dumps({'checks':checks,'reader':'PDFium','pages':[3,3,3],'rasterSize':[1920,1080],'notesPixels':'exactly unchanged'},ensure_ascii=False,indent=2)+'\n')
