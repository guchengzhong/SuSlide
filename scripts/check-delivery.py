"""Browser PDF/history/share delivery, anonymous access, revocation and PDFium rendering."""
from browser_session import editor_context
from pathlib import Path
import base64
import json
import struct
import subprocess
import time
import urllib.request
import uuid
import zlib
import pypdfium2 as pdfium
from PIL import ImageChops
from playwright.sync_api import sync_playwright, expect

root=Path(__file__).resolve().parent.parent;env=dict(line.split('=',1) for line in (root/'.env').read_text().splitlines() if '=' in line);opener=urllib.request.build_opener(urllib.request.ProxyHandler({}));nonce=uuid.uuid4().hex[:8];checks=[];errors=[];out=root/'.local/delivery';out.mkdir(parents=True,exist_ok=True)
def request(path,body=None):
    r=urllib.request.Request('http://127.0.0.1:3001'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN'],'Content-Type':'application/json'});return json.loads(opener.open(r,timeout=30).read())
def passed(label):checks.append(label);print('PASS:',label,flush=True)
def until(page,fn,label):
    end=time.time()+20
    while time.time()<end:
        if fn():passed(label);return
        page.wait_for_timeout(100)
    page.screenshot(path=str(out/'failure.png'),full_page=True);raise AssertionError(label)
def current():return request('/api/decks/'+deck_id)
def chunk(name,data):return struct.pack('>I',len(data))+name+data+struct.pack('>I',zlib.crc32(name+data)&0xffffffff)
png=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',3,1,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(b'\0'+bytes([230,50,50,255,40,190,90,255,45,90,220,255])))+chunk(b'IEND',b'')
d=request('/api/decks',{'title':'固定交付原稿 '+nonce});deck_id=d['id'];asset=request('/api/assets',{'deckId':deck_id,'name':'交付原图','mime':'image/png','data':base64.b64encode(png).decode()})
setup=r'''
import{createChart,createTable,defaultStyle,defaultFooter,dependenciesFor,makeElement}from'@suslide/document';const[id,assetId]=process.argv.slice(1),headers={Authorization:`Bearer ${process.env.SUSLIDE_EDITOR_TOKEN}`,'Content-Type':'application/json'},base='http://127.0.0.1:3001';async function call(path,body){const r=await fetch(base+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});if(!r.ok)throw new Error(await r.text());return r.json()}let d=await call(`/api/decks/${id}`),n=0;async function apply(ops){d=(await call(`/api/decks/${id}/operations`,{idempotencyKey:`delivery_${crypto.randomUUID()}`,readSet:dependenciesFor(d,ops),ops})).deck}const first=d.slides[0].id,title=makeElement({id:'delivery_title',type:'text',name:'交付标题',text:'分享时的原始标题',geometry:{x:90,y:95,width:950,height:90,rotation:0},style:{...defaultStyle,fontSizePt:32,bold:true}}),line=makeElement({id:'delivery_accent',type:'rect',geometry:{x:95,y:210,width:80,height:8,rotation:0},style:{...defaultStyle,fill:'#536FE7'}}),table=createTable('delivery_table',3,2,()=>`delivery_part_${++n}`,[['项目','数量'],['A','001'],['B','20']]),chart=createChart('delivery_chart','bar',()=>`delivery_series_${++n}`);table.geometry={x:90,y:140,width:450,height:300,rotation:0};chart.geometry={x:600,y:120,width:570,height:470,rotation:0};await apply([{type:'addElement',slideId:first,element:title},{type:'addElement',slideId:first,element:line},{type:'groupElements',slideId:first,groupId:'delivery_group',name:'交付标题组合',objectIds:[title.id,line.id]},{type:'addElement',slideId:first,element:makeElement({id:'delivery_picture',type:'image',assetId,geometry:{x:1050,y:80,width:150,height:90,rotation:0}})},{type:'setNotes',slideId:first,notes:'不得公开的备注 DELIVER_PRIVATE_731'},{type:'addSlide',slideId:'delivery_data',name:'数据页',elements:[table,chart],notes:'第二页内部演讲者备注'},{type:'addSlide',slideId:'delivery_removed',name:'后续删除页面',elements:[makeElement({id:'delivery_removed_title',type:'text',text:'旧版本仍应有这一页'})]},{type:'setFooter',footer:{...defaultFooter,text:'交付验收',showOnFirstSlide:true,showSlideNumber:true}}]);const old=(await call(`/api/decks/${id}/versions`)).versions[0];for(let i=0;i<32;i++)await apply([{type:'renameDeck',title:`交付当前文稿 ${i+1}`}]);console.log(JSON.stringify({old,deck:d,first}));
'''
r=subprocess.run(['node','--env-file=.env','--import','tsx','--input-type=module','--eval',setup,deck_id,asset['id']],cwd=root,capture_output=True,text=True,timeout=45);assert r.returncode==0,r.stderr;fixture=json.loads(r.stdout);old=fixture['old'];first=fixture['first']
def pdf_check(file,expected_pages,name):
    doc=pdfium.PdfDocument(file);assert len(doc)==expected_pages;renders=[]
    for i,page in enumerate(doc):
        assert tuple(page.get_size())==(960,540);assert page.get_textpage().get_text_bounded().strip();bitmap=page.render(scale=2);image=bitmap.to_pil().convert('RGB');image.save(out/f'{name}-page-{i+1}.png');renders.append(image);bitmap.close();page.close()
    doc.close();return renders
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch();ctx=editor_context(browser,viewport={'width':1600,'height':1000},permissions=['clipboard-read','clipboard-write']);ctx.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+')');p=ctx.new_page();p.on('pageerror',lambda e:errors.append(str(e)));p.goto('http://localhost:5173',wait_until='networkidle')
    p.get_by_role('button',name='文件',exact=True).click()
    with p.expect_download() as dl:p.get_by_role('menuitem',name='导出 PDF',exact=True).click()
    current_pdf=out/'current.pdf';dl.value.save_as(str(current_pdf));current_images=pdf_check(current_pdf,3,'current');pixels=list(current_images[0].get_flattened_data());assert sum(abs(r-83)<4 and abs(g-111)<4 and abs(b-231)<4 for r,g,b in pixels)>200;assert sum(abs(r-230)<4 and abs(g-50)<4 and abs(b-50)<4 for r,g,b in pixels)>100;passed('文件菜单实际下载三页 PDF，PDFium 打开并渲染中文、原图与形状颜色')
    p.get_by_role('button',name='分享',exact=True).click();sd=p.get_by_role('dialog',name='固定版本分享',exact=True);expect(sd.get_by_role('button',name='加载更早版本',exact=True)).to_be_visible();sd.get_by_role('button',name='加载更早版本',exact=True).click();sd.get_by_label('分享版本',exact=True).select_option(old['id']);passed('分享版本可分页选择早于首批列表的历史快照')
    before=current();with_response=p.expect_response(lambda r:r.request.method=='POST' and r.url.endswith('/shares'))
    with with_response as result:sd.get_by_role('button',name='创建分享链接',exact=True).click()
    share=result.value.json();row=sd.locator(f'[data-share-id="{share["id"]}"]');expect(row).to_contain_text('版本 2');row.get_by_role('button',name='复制链接',exact=True).click();url=p.evaluate('navigator.clipboard.readText()');assert url.endswith(share['token']);assert current()==before;passed('创建/复制固定版本分享链接，正文和版本链不改变')
    anon=browser.new_context(viewport={'width':1440,'height':950});reader=anon.new_page();reader.on('pageerror',lambda e:errors.append(str(e)));private_reads=[];reader.on('request',lambda r:private_reads.append(r.url) if '/api/' in r.url and '/api/public/' not in r.url else None);reader.goto(url,wait_until='networkidle');expect(reader.locator('.shared-title h1')).to_have_text(old['title']);expect(reader.locator('.shared-title')).to_contain_text('固定版本 2');expect(reader.get_by_role('button',name='分享上一页',exact=True)).to_be_disabled();assert not private_reads and not anon.cookies();assert 'DELIVER_PRIVATE_731' not in reader.content();assert anon.request.get('http://localhost:5173/api/decks/'+deck_id).status==401;passed('匿名窗口可查看分享而不登录，也不会读取私有文稿/会话或透露备注')
    reader.get_by_role('button',name='分享下一页',exact=True).click();expect(reader.locator('.shared-stage img')).to_have_attribute('alt','第 2 页 · 数据页');reader.keyboard.press('End');expect(reader.locator('.shared-stage img')).to_have_attribute('alt','第 3 页 · 后续删除页面');reader.keyboard.press('Home');reader.locator('.shared-stage img').wait_for();assert reader.locator('.shared-stage img').evaluate('(i)=>i.complete&&i.naturalWidth===1280');passed('匿名页面导航/方向键/Home/End 和首尾禁用正确')
    reader.get_by_role('button',name='全屏查看',exact=True).click();reader.wait_for_function('Boolean(document.fullscreenElement)');reader.evaluate('document.exitFullscreen()');passed('分享页面可进入浏览器全屏查看')
    # Change current document and delete a page; the old shared version stays fixed.
    change=r'''
import{pool}from'./apps/api/src/store.ts';import{dependenciesFor}from'@suslide/document';const[id]=process.argv.slice(1),headers={Authorization:`Bearer ${process.env.SUSLIDE_EDITOR_TOKEN}`,'Content-Type':'application/json'},base='http://127.0.0.1:3001',d=await(await fetch(`${base}/api/decks/${id}`,{headers})).json(),ops=[{type:'setText',slideId:d.slides[0].id,objectId:'delivery_title',text:'后来编辑的当前标题'},{type:'deleteSlide',slideId:'delivery_removed'}];const r=await fetch(`${base}/api/decks/${id}/operations`,{method:'POST',headers,body:JSON.stringify({idempotencyKey:'delivery_later',readSet:dependenciesFor(d,ops),ops})});if(!r.ok)throw new Error(await r.text());await pool.end();
'''
    r=subprocess.run(['node','--env-file=.env','--import','tsx','--input-type=module','--eval',change,deck_id],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr;reader.reload(wait_until='networkidle');expect(reader.locator('.shared-title')).to_contain_text('3 页');reader.keyboard.press('End');expect(reader.locator('.shared-stage img')).to_have_attribute('alt','第 3 页 · 后续删除页面');passed('后续正文修改和删页不会改变分享标题、版本、页数或原页面')
    with reader.expect_download() as dl:reader.get_by_role('button',name='下载 PDF',exact=True).click()
    shared_pdf=out/'shared.pdf';dl.value.save_as(str(shared_pdf));shared_images=pdf_check(shared_pdf,3,'shared');assert all(ImageChops.difference(a,b).getbbox() is None for a,b in zip(current_images,shared_images));passed('匿名下载 PDF 使用分享时的原版本，PDFium 渲染与修改前页面逐像素一致')
    reader.set_viewport_size({'width':600,'height':850});reader.keyboard.press('Home');assert reader.evaluate('document.documentElement.scrollWidth<=innerWidth');reader.screenshot(path=str(out/'share-mobile.png'),full_page=True);reader.set_viewport_size({'width':1440,'height':950});reader.screenshot(path=str(out/'share-viewer.png'),full_page=True);passed('桌面与窄屏分享界面均无水平溢出')
    sd.get_by_role('button',name='关闭分享设置',exact=True).click();p.get_by_role('button',name='查看版本记录',exact=True).click();vd=p.get_by_role('dialog',name='版本记录',exact=True);vd.get_by_role('button',name='加载更早版本',exact=True).click();vd.get_by_role('button',name='查看版本 2',exact=True).click()
    with p.expect_download() as dl:vd.get_by_role('button',name='导出 PDF',exact=True).click()
    historical=out/'historical.pdf';dl.value.save_as(str(historical));historical_images=pdf_check(historical,3,'historical');assert all(ImageChops.difference(a,b).getbbox() is None for a,b in zip(shared_images,historical_images));vd.get_by_role('button',name='关闭版本记录',exact=True).click();passed('版本记录窗口可导出历史 PDF，与同一固定分享版本一致')
    p.get_by_role('button',name='文件',exact=True).click()
    with p.expect_download() as dl:p.get_by_role('menuitem',name='导出 PDF',exact=True).click()
    latest=out/'latest.pdf';dl.value.save_as(str(latest));assert len(pdf_check(latest,2,'latest'))==2;passed('当前稿 PDF 独立反映后来的编辑和删页')
    p.get_by_role('button',name='分享',exact=True).click();sd=p.get_by_role('dialog',name='固定版本分享',exact=True);sd.get_by_label('允许分享访客下载 PDF',exact=True).uncheck();sd.get_by_label('分享有效期',exact=True).select_option('1')
    with p.expect_response(lambda r:r.request.method=='POST' and r.url.endswith('/shares')) as response:sd.get_by_role('button',name='创建分享链接',exact=True).click()
    restricted=response.value.json();read_only=anon.new_page();read_only.goto('http://localhost:5173/share/'+restricted['token'],wait_until='networkidle');expect(read_only.get_by_role('button',name='下载 PDF',exact=True)).to_have_count(0);assert anon.request.get('http://localhost:5173/api/public/shares/'+restricted['token']+'/export.pdf').status==403;passed('仅在线查看分享隐藏下载入口，直接请求 PDF 也被拒绝')
    expire="import{pool}from'./apps/api/src/store.ts';await pool.query(\"UPDATE presentation_shares SET expires_at=now()-interval '1 minute' WHERE id=$1\",[process.argv[1]]);await pool.end();";r=subprocess.run(['node','--env-file=.env','--import','tsx','--input-type=module','--eval',expire,restricted['id']],cwd=root,capture_output=True,text=True,timeout=20);assert r.returncode==0,r.stderr;read_only.evaluate("window.dispatchEvent(new Event('focus'))");expect(read_only.get_by_role('heading',name='分享暂不可用',exact=True)).to_be_visible();passed('到期后已打开的阅读页再次检查会清除页面并显示失效')
    row=sd.locator(f'[data-share-id="{share["id"]}"]');row.get_by_role('button',name='撤销链接',exact=True).click();expect(row).to_contain_text('已撤销');reader.evaluate("window.dispatchEvent(new Event('focus'))");expect(reader.get_by_role('heading',name='分享暂不可用',exact=True)).to_be_visible();assert anon.request.get('http://localhost:5173/api/public/shares/'+share['token']+'/pages/0.png').status==410;passed('用户撤销后匿名阅读与直接页面读取均失效')
    # A successful creation with lost response must retry the same request.
    lost={'done':False};initial_count=len(request(f'/api/decks/{deck_id}/shares')['shares'])
    def lose(route):
        if route.request.method=='POST' and not lost['done']:lost['done']=True;route.fetch();route.abort('failed')
        else:route.continue_()
    p.route(f'**/api/decks/{deck_id}/shares',lose);sd.get_by_label('允许分享访客下载 PDF',exact=True).check();sd.get_by_role('button',name='创建分享链接',exact=True).click();expect(sd.get_by_role('alert')).to_be_visible();p.unroute(f'**/api/decks/{deck_id}/shares',lose);sd.get_by_role('button',name='创建分享链接',exact=True).click();expect(sd.get_by_role('status')).to_contain_text('分享链接已创建');assert len(request(f'/api/decks/{deck_id}/shares')['shares'])==initial_count+1;passed('创建响应丢失后可重试，数据库只增加一个分享')
    p.screenshot(path=str(out/'share-settings.png'),full_page=True);sd.get_by_role('button',name='关闭分享设置',exact=True).click();invalid=anon.new_page();invalid.goto('http://localhost:5173/share/invalid',wait_until='networkidle');expect(invalid.get_by_role('heading',name='分享暂不可用',exact=True)).to_be_visible();expect(invalid.get_by_text('找不到这条分享链接',exact=True)).to_be_visible();passed('无效分享链接显示阅读错误，不要求登录或泄露文稿信息')
    assert not errors,errors;passed('PDF 下载、管理窗口和匿名分享无浏览器运行异常');browser.close()
(out/'result.json').write_text(json.dumps({'checks':checks,'deckId':deck_id,'versionId':old['id'],'shareIds':[share['id'],restricted['id']],'pdfReader':'PDFium via pypdfium2','pdfPages':[3,3,3,2],'fixedVersionPixels':'exact match at 1920×1080','pdfText':'Selectable PDF text and vector artwork'},ensure_ascii=False,indent=2)+'\n');print('Delivery browser/PDF checks complete:',len(checks),flush=True)
