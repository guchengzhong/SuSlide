"""Real browser clipboard, exact multi-selection, thumbnail slideshow and WPS drawing paste."""
from browser_session import editor_context
from pathlib import Path
import base64,json,subprocess,time,urllib.request,urllib.error,uuid,struct,zlib
from playwright.sync_api import sync_playwright,expect
root=Path(__file__).resolve().parent.parent
env=dict(l.split('=',1) for l in (root/'.env').read_text().splitlines() if '=' in l)
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def api(path,body=None):
    return json.loads(opener.open(urllib.request.Request('http://127.0.0.1:3001'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN'],'Content-Type':'application/json'}),timeout=20).read())
workspace=api('/api/workspaces',{'name':'内部剪贴板验收 '+uuid.uuid4().hex[:6]})
d=api('/api/decks',{'title':'剪贴板与选择行为验收','workspaceId':workspace['id']});deck_id=d['id'];slide_id=d['slides'][0]['id']
js=r'''
import {dependenciesFor,makeElement} from '@suslide/document';
const d=JSON.parse(process.argv[1]),s=d.slides[0].id;
const ops=[...['顶部对象','中间对象','底部对象'].map((name,i)=>({type:'addElement',slideId:s,element:makeElement({id:`clip_${i}`,type:'rect',name,geometry:{x:200,y:70+i*220,width:200,height:100,rotation:0}})})),{type:'addSlide',slideId:'clip_page_2',name:'第二页'},{type:'addSlide',slideId:'clip_page_3',name:'第三页'}];
console.log(JSON.stringify({idempotencyKey:'clipboard_seed',readSet:dependenciesFor(d,ops),ops}));
'''
r=subprocess.run(['node','--import','tsx','--input-type=module','--eval',js,json.dumps(d)],cwd=root,capture_output=True,text=True,check=True)
api('/api/decks/'+deck_id+'/operations',json.loads(r.stdout))
def current():return api('/api/decks/'+deck_id)
def objects(index=0):return current()['slides'][index]['elements']
checks=[]
def passed(label):checks.append(label);print('PASS:',label,flush=True)
def until(test,label):
    end=time.time()+20
    while time.time()<end:
        if test():expect(p.locator('.save-state')).to_contain_text('已保存');passed(label);return
        p.wait_for_timeout(80)
    p.screenshot(path=str(root/'.local/clipboard-failure.png'),full_page=True);raise AssertionError(label)
def png():
    def chunk(n,d):return struct.pack('>I',len(d))+n+d+struct.pack('>I',zlib.crc32(n+d)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',80,40,8,6,0,0,0))+chunk(b'IDAT',zlib.compress((b'\0'+bytes([35,170,95,255])*80)*40))+chunk(b'IEND',b'')
image=base64.b64encode(png()).decode()
with sync_playwright() as pw:
    exe=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))[-1]
    browser=pw.chromium.launch(executable_path=str(exe),args=['--no-sandbox'])
    context=editor_context(browser,viewport={'width':1440,'height':1000})
    context.grant_permissions(['clipboard-read','clipboard-write'],origin='http://localhost:5173')
    context.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+');localStorage.setItem("mappt.workspace.local-editor",'+json.dumps(workspace['id'])+');')
    p=context.new_page();errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.goto('http://localhost:5173',wait_until='networkidle')
    p.get_by_role('button',name='顶部对象',exact=True).click();p.get_by_role('button',name='底部对象',exact=True).click(modifiers=['Shift'])
    expect(p.locator('.layer-row[aria-pressed=true]')).to_have_count(2)
    assert set(p.locator('.layer-row[aria-pressed=true]').evaluate_all('(nodes)=>nodes.map(n=>n.textContent)'))=={'顶部对象','底部对象'}
    passed('只选择顶部和底部，中间对象没有被选中')
    box=p.locator('.slide-paper').bounding_box();scale=box['width']/1280
    colors=p.evaluate('''scale=>{const c=document.querySelector('.slide-paper canvas'),ctx=c.getContext('2d');return [220,350,450].map(y=>[...ctx.getImageData(Math.round(198*scale),Math.round(y*scale),1,1).data]);}''',scale)
    assert all(not(abs(c[0]-197)<20 and abs(c[1]-83)<20 and abs(c[2]-47)<20) for c in colors),colors
    passed('多选边框按对象分别显示，中间空隙没有统一大框')
    before={e['id']:e['geometry'] for e in objects()};p.keyboard.press('Shift+ArrowRight')
    until(lambda:objects()[0]['geometry']['x']==210 and objects()[2]['geometry']['x']==210,'方向键只移动上下两个选中对象')
    assert objects()[1]['geometry']==before['clip_1']
    p.keyboard.press('Delete');until(lambda:len(objects())==1 and objects()[0]['id']=='clip_1','删除只移除选中对象，中间对象保留')
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(objects())==3,'撤销恢复两个对象')
    p.get_by_role('button',name='顶部对象',exact=True).click();p.keyboard.press('Control+c')
    clipboard=p.evaluate('''async()=>{const i=await navigator.clipboard.read();return Promise.all(i.map(async x=>({types:x.types,html:x.types.includes('text/html')?await(await x.getType('text/html')).text():''})));}''')
    assert any('data-mappt-clipboard' in x['html'] for x in clipboard)
    passed('Ctrl+C 写入真实系统剪贴板的结构化对象和文字')
    second=context.new_page();second.goto('http://localhost:5173',wait_until='networkidle');second.get_by_label('幻灯片编辑区',exact=True).focus();second.keyboard.press('Control+v')
    until(lambda:len(objects())==4,'另一浏览器标签页 Ctrl+V 仍能粘贴独立对象')
    second.close();p.bring_to_front();expect(p.locator('.layer-row')).to_have_count(4);p.get_by_label('幻灯片编辑区',exact=True).focus()
    def clipboard_image():p.evaluate('''async data=>{const b=new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:'image/png'});await navigator.clipboard.write([new ClipboardItem({'image/png':b})]);}''',image)
    clipboard_image();rev=current()['revision'];p.keyboard.press('Control+v')
    until(lambda:len(objects())==5 and objects()[-1]['type']=='image','截图 PNG 从系统剪贴板插入，旧复制对象不干扰')
    assert current()['revision']==rev+1 and objects()[-1]['geometry']['width']/objects()[-1]['geometry']['height']==2
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(objects())==4,'截图粘贴一次撤销')
    # Both files must land in one body transaction and undo together.
    rev=current()['revision']
    p.evaluate('''data=>{const d=new DataTransfer();for(let i=0;i<2;i++)d.items.add(new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],'截图'+i+'.png',{type:'image/png'}));document.querySelector('.canvas-workspace').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}));}''',image)
    until(lambda:len(objects())==6,'一次粘贴多张图片全部插入');assert current()['revision']==rev+1
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(objects())==4,'多图粘贴一次撤销')
    p.evaluate("navigator.clipboard.writeText('新的外部文字')");p.get_by_label('幻灯片编辑区',exact=True).focus();p.keyboard.press('Control+v')
    until(lambda:len(objects())==5 and objects()[-1]['text']=='新的外部文字','外部纯文字粘贴成为可编辑文本框')
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(objects())==4,'撤销外部文字')
    field=p.get_by_label('文稿名称');field.focus();p.keyboard.press('Control+a');p.keyboard.press('Control+v');expect(field).to_have_value('新的外部文字');p.keyboard.press('Escape');assert len(objects())==4
    passed('输入框 Ctrl+V 保留原生文字粘贴，不向画布添加对象')
    p.get_by_role('button',name='选择第 2 页',exact=True).dblclick();expect(p.locator('.presentation-overlay')).to_be_visible();expect(p.locator('.presentation-controls')).to_contain_text('2 / 3');p.keyboard.press('ArrowRight');expect(p.locator('.presentation-controls')).to_contain_text('3 / 3');p.keyboard.press('Escape');expect(p.locator('.presentation-overlay')).to_have_count(0)
    passed('双击左侧第二页缩略图从第二页放映，翻页和 Esc 正常')
    p.get_by_role('button',name='选择第 1 页',exact=True).click();clipboard_image();pending=[]
    p.route('**/api/assets',lambda route:pending.append(route));p.get_by_label('幻灯片编辑区',exact=True).focus();p.keyboard.press('Control+v')
    end=time.time()+10
    while not pending and time.time()<end:p.wait_for_timeout(50)
    assert pending;p.get_by_role('button',name='选择第 2 页',exact=True).click();pending.pop().continue_();p.unroute('**/api/assets');p.wait_for_timeout(600)
    assert len(objects())==4 and not objects(1)
    passed('上传期间切页取消插入，不误贴到其他页面')
    p.get_by_label('幻灯片编辑区',exact=True).focus();revision=current()['revision']
    p.evaluate("const d=new DataTransfer();d.setData('application/x-mappt-elements+json',JSON.stringify({version:1,elements:[{id:'invalid'}],groups:[]}));document.querySelector('.canvas-workspace').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))")
    expect(p.get_by_text('剪贴板内容无效，请重新复制对象',exact=True)).to_be_visible();assert current()['revision']==revision
    passed('非法结构化剪贴板给出清晰提示且不产生部分修改')
    # Import a real WPS-owned selection without writing to the user's host clipboard ourselves.
    (root/'.local/clipboard-source.png').write_bytes(png())
    windows_image=subprocess.check_output(['wslpath','-w',str(root/'.local/clipboard-source.png')],text=True).strip()
    control=root/'.local'/('clipboard-control-'+uuid.uuid4().hex)
    windows_control=subprocess.check_output(['wslpath','-w',str(control)],text=True).strip()
    script=base64.b64encode((root/'scripts/clipboard-fixture.ps1').read_text().replace('__IMAGE__',windows_image.replace("'","''")).replace('__CONTROL__',windows_control.replace("'","''")).encode('utf-16-le')).decode()
    fixture=subprocess.Popen(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-STA','-EncodedCommand',script],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8-sig',errors='replace')
    try:
        ready=fixture.stdout.readline();assert '"ready":true' in ready,(ready,fixture.stderr.read())
        native=api('/api/decks/'+deck_id+'/clipboard',{'empty':True});assert native.get('gvml'),list(native)
        (root/'.local/wps-clipboard.gvml').write_bytes(base64.b64decode(native['gvml']))
        p.get_by_label('幻灯片编辑区',exact=True).focus()
        p.evaluate("document.querySelector('.canvas-workspace').dispatchEvent(new ClipboardEvent('paste',{clipboardData:new DataTransfer(),bubbles:true,cancelable:true}))")
        until(lambda:len(objects(1))==4,'WPS 12 实际复制的文字、矩形、椭圆和图片粘贴成可编辑对象')
        imported=current()['slides'][1];assert len(imported.get('groups',[]))==1 and {e['type'] for e in imported['elements']}=={'text','rect','ellipse','image'}
        assert next(e for e in imported['elements'] if e['type']=='text')['text']=='SUSLIDE native clipboard'
        passed('WPS 分组、原始图片与独立文本结构保留')
        image_id=next(e['assetId'] for e in imported['elements'] if e['type']=='image')
        image_bytes=opener.open(urllib.request.Request('http://127.0.0.1:3001/api/assets/'+image_id,headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN']})).read()
        assert image_bytes==png();passed('WPS 图片保留原始 PNG 字节')
        # Host preview matching: a different browser screenshot must not paste host-native shapes.
        mismatch=api('/api/decks/'+deck_id+'/clipboard',{'preview':{'width':80,'height':40,'pixels':[0]*100}});assert not mismatch
        passed('浏览器剪贴板与宿主预览不匹配时不会误贴旧 Office 对象')
        if native.get('image'):
            result=p.evaluate('''async image=>{const {previewSignature}=await import('/src/clipboard.ts');return previewSignature(new File([Uint8Array.from(atob(image),c=>c.charCodeAt(0))],'office.png',{type:'image/png'}));}''',native['image'])
            matched=api('/api/decks/'+deck_id+'/clipboard',{'preview':result});assert matched.get('gvml')
            passed('浏览器图像与 WPS 预览匹配时可读取对应原生绘图')
        text_name=next(e['name'] for e in imported['elements'] if e['type']=='text')
        p.get_by_role('button',name=text_name,exact=True).dblclick();editor=p.get_by_label('画布文字编辑');editor.fill('WPS 对象在网页继续编辑');editor.press('Control+Enter')
        until(lambda:any(e['text']=='WPS 对象在网页继续编辑' for e in objects(1)),'粘贴的 WPS 文字可双击修改并保存')
        data=opener.open(urllib.request.Request('http://127.0.0.1:3001/api/decks/'+deck_id+'/export.pptx',headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN']})).read();(root/'.local/clipboard-export.pptx').write_bytes(data)
            # Unsupported native shape uses the preview, with an explicit image notice.
        control.write_text('mixed');assert 'unsupported' in fixture.stdout.readline()
        before=len(objects(1));p.get_by_label('幻灯片编辑区',exact=True).focus()
        p.evaluate("document.querySelector('.canvas-workspace').dispatchEvent(new ClipboardEvent('paste',{clipboardData:new DataTransfer(),bubbles:true,cancelable:true}))")
        until(lambda:len(objects(1))==before+6,'混合选区保留文字、图形与原图，仅复杂成员生成图片预览')
        imported=objects(1)[before:];assert len([e for e in imported if e.get('officeFallback')])==1
        assert any(e['type']=='text' and e['text']=='SUSLIDE native clipboard' for e in imported)
        assert any(e['type']=='text' and e['text']=='Editable label' for e in imported)
        expect(p.locator('.toast')).to_contain_text('1 个复杂对象使用独立图片预览')
        preview=next(e for e in imported if e.get('officeFallback'));preview_bytes=opener.open(urllib.request.Request('http://127.0.0.1:3001/api/assets/'+preview['assetId'],headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN']})).read()
        pixels=p.evaluate('''async image=>{const b=await createImageBitmap(new Blob([Uint8Array.from(atob(image),c=>c.charCodeAt(0))],{type:'image/png'}));const c=document.createElement('canvas');c.width=b.width;c.height=b.height;const x=c.getContext('2d');x.drawImage(b,0,0);const rgba=x.getImageData(0,0,b.width,b.height).data;let white=0;for(let i=0;i<rgba.length;i+=4)if(rgba[i+3]>250&&rgba[i]>245&&rgba[i+1]>245&&rgba[i+2]>245)white++;return [x.getImageData(0,0,1,1).data[3],x.getImageData(Math.floor(b.width/2),Math.floor(b.height/2),1,1).data[3],white]}''',base64.b64encode(preview_bytes).decode())
        assert pixels==[0,255,0],pixels;passed('复杂成员预览有透明背景，原白字保持独立文字且不重复烘焙到图片')
        try:api('/api/decks/'+deck_id+'/clipboard',{'image':False,'render':{'snapshot':'0'*64,'count':4,'objects':[{'path':[3],'hideText':False}]}})
        except urllib.error.HTTPError as error:assert error.code==409 and json.loads(error.read())['code']=='CLIPBOARD_CHANGED'
        else:raise AssertionError('A stale clipboard snapshot was accepted')
        passed('剪贴板版本不匹配时拒绝生成错误对象预览')
        p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(objects(1))==before,'混合原生对象与图片预览可以一次撤销')
        p.get_by_role('button',name='重做',exact=True).click();until(lambda:len(objects(1))==before+6,'重做保留原生文字、组合与独立预览')
        held=[]
        p.route('**/clipboard',lambda route:held.append(route) if route.request.post_data_json.get('render') else route.continue_())
        p.get_by_label('幻灯片编辑区',exact=True).focus();p.evaluate("document.querySelector('.canvas-workspace').dispatchEvent(new ClipboardEvent('paste',{clipboardData:new DataTransfer(),bubbles:true,cancelable:true}))")
        end=time.time()+10
        while not held and time.time()<end:p.wait_for_timeout(40)
        assert held;p.get_by_role('button',name='选择第 3 页',exact=True).click();held.pop().continue_();p.unroute('**/clipboard')
        expect(p.get_by_role('status').filter(has_text='正在粘贴')).to_have_count(0,timeout=20000)
        assert len(objects(1))==before+6 and not objects(2);passed('生成复杂对象预览期间切页取消插入，两个页面内容均不受影响')
    finally:
        if fixture.poll() is None:control.write_text('done')
        fixture.communicate(timeout=20)
        control.unlink(missing_ok=True)
    assert not errors,errors;passed('浏览器无未处理异常')
    browser.close()
(root/'.local/clipboard-result.json').write_text(json.dumps({'checks':checks,'count':len(checks),'deckId':deck_id},ensure_ascii=False,indent=2))
print('Clipboard checks complete:',len(checks),flush=True)
