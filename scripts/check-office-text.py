"""Real WPS colored labels: clipboard, edit contrast, undo, export and measured latency."""
from browser_session import editor_context
from pathlib import Path
import base64,json,subprocess,time,urllib.request,uuid,statistics,struct,zlib
from concurrent.futures import ThreadPoolExecutor
from playwright.sync_api import sync_playwright,expect
root=Path(__file__).resolve().parent.parent
env=dict(l.split('=',1) for l in (root/'.env').read_text().splitlines() if '=' in l)
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def api(path,body=None,binary=False):
    r=urllib.request.Request('http://127.0.0.1:3001'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN'],'Content-Type':'application/json'})
    data=opener.open(r,timeout=20).read();return data if binary else json.loads(data)
workspace=api('/api/workspaces',{'name':'内部彩色文字验收 '+uuid.uuid4().hex[:6]})
deck=api('/api/decks',{'title':'彩色标签粘贴验收','workspaceId':workspace['id']});deck_id=deck['id']
def chunk(name,data):return struct.pack('>I',len(data))+name+data+struct.pack('>I',zlib.crc32(name+data)&0xffffffff)
png=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',80,40,8,6,0,0,0))+chunk(b'IDAT',zlib.compress((b'\0'+bytes([35,170,95,255])*80)*40))+chunk(b'IEND',b'')
(root/'.local/office-text-source.png').write_bytes(png)
control=root/'.local'/('office-text-control-'+uuid.uuid4().hex)
def windows(path):return subprocess.check_output(['wslpath','-w',str(path)],text=True).strip().replace("'","''")
# Use only test-owned material. The fixture privately preserves/restores the host clipboard.
s=(root/'scripts/clipboard-fixture.ps1').read_text().replace('__IMAGE__',windows(root/'.local/office-text-source.png')).replace('__CONTROL__',windows(control))
s=s.replace("$shape=$slide.Shapes.AddShape(1", "$text.Name='底色文本框';$text.Fill.Visible=-1;$text.Fill.ForeColor.RGB=0xA04A20;$text.Line.Visible=0;$text.TextFrame.AutoSize=0;$text.Height=90;$text.TextFrame.MarginLeft=18;$text.TextFrame.MarginRight=24;$text.TextFrame.MarginTop=9;$text.TextFrame.MarginBottom=12;$text.TextFrame.VerticalAnchor=3;$text.TextFrame.TextRange.Font.Color.RGB=0xFFFFFF\n $shape=$slide.Shapes.AddShape(5")
s=s.replace('$shape.Fill.ForeColor.RGB=255', "$shape.Name='圆角标签';$shape.Fill.ForeColor.RGB=0x40A020;$shape.TextFrame.TextRange.Text=('彩色标签'+[char]11+'第二行');$shape.TextFrame.TextRange.Font.Color.RGB=0xFFFFFF;$shape.TextFrame.TextRange.Font.Size=26;$shape.TextFrame.TextRange.Font.Bold=-1;$shape.TextFrame.VerticalAnchor=3;$shape.TextFrame.MarginLeft=12;$shape.TextFrame.MarginRight=12")
fixture=subprocess.Popen(['/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','-NoProfile','-NonInteractive','-STA','-EncodedCommand',base64.b64encode(s.encode('utf-16-le')).decode()],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8-sig',errors='replace')
checks=[]
def passed(label):checks.append(label);print('PASS:',label,flush=True)
try:
    assert 'ready' in fixture.stdout.readline()
    ms=[]
    for _ in range(7):
        start=time.perf_counter();native=api('/api/decks/'+deck_id+'/clipboard',{'empty':True,'image':False});ms.append((time.perf_counter()-start)*1000)
    assert native.get('gvml') and 'image' not in native
    passed('原生粘贴不重复返回预览 PNG，连续请求读取当前剪贴板')
    with ThreadPoolExecutor(max_workers=3) as pool:
        values=list(pool.map(lambda body:api('/api/decks/'+deck_id+'/clipboard',body),[{'empty':True,'image':False},{'empty':True,'image':True},{'preview':{'width':1,'height':1,'pixels':[0]*100}}]))
    assert values[0].get('gvml')==values[1].get('gvml') and 'image' not in values[0] and values[1].get('image') and values[2]=={}
    passed('并发读取保持独立结果，匹配失败不会返回上一份对象')
    lifecycle=r'''
import assert from 'node:assert/strict';
import {nativeClipboard,stopNativeClipboard} from './apps/api/src/clipboard.ts';
const access={user:{id:'local-editor'}},input={empty:true,image:false};
try {
  const first=await nativeClipboard(input,access);assert.ok(first.gvml);
  const pending=nativeClipboard(input,access);await new Promise(r=>setImmediate(r));stopNativeClipboard();
  await pending;
  const next=await nativeClipboard(input,access);assert.equal(next.gvml,first.gvml);
  console.log('owned host stop/restart passed');
}finally{stopNativeClipboard();}
'''
    checked=subprocess.run(['node','--import','tsx','--input-type=module','--eval',lifecycle],cwd=root,capture_output=True,text=True,timeout=15)
    assert checked.returncode==0,checked.stderr
    passed('宿主进程中断结束等待，下一次粘贴自动恢复')
    with sync_playwright() as pw:
        exe=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))[-1]
        b=pw.chromium.launch(executable_path=str(exe),args=['--no-sandbox']);context=editor_context(b,viewport={'width':1440,'height':1000})
        context.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+');localStorage.setItem("mappt.workspace.local-editor",'+json.dumps(workspace['id'])+');')
        p=context.new_page();errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.goto('http://localhost:5173',wait_until='networkidle')
        def current():return api('/api/decks/'+deck_id)
        def elements():return current()['slides'][0]['elements']
        def until(test,label):
            end=time.time()+15
            while time.time()<end:
                if test():expect(p.locator('.save-state')).to_contain_text('已保存');passed(label);return
                p.wait_for_timeout(40)
            p.screenshot(path=str(root/'.local/office-text-failure.png'),full_page=True);raise AssertionError(label)
        def paste():p.evaluate("document.querySelector('.canvas-workspace').dispatchEvent(new ClipboardEvent('paste',{clipboardData:new DataTransfer(),bubbles:true,cancelable:true}))")
        # Hold the native response to check immediate status feedback without timing assumptions.
        held=[];p.route('**/clipboard',lambda r:held.append(r));paste()
        expect(p.get_by_role('status').filter(has_text='正在粘贴')).to_be_visible()
        end=time.time()+5
        while not held and time.time()<end:p.wait_for_timeout(20)
        paste_start=time.perf_counter();held.pop().continue_();p.unroute('**/clipboard')
        until(lambda:len(elements())==6,'带底色文本框与彩色圆角标签都保留形状和可编辑文字')
        paste_ms=(time.perf_counter()-paste_start)*1000
        page=current()['slides'][0];byname={e['name']:e for e in page['elements']}
        bg=byname['底色文本框 背景'];text=byname['底色文本框'];shape=byname['圆角标签'];label=byname['圆角标签 文字']
        assert bg['style']['fill'].upper()=='#204AA0' and shape['type']=='roundRect' and shape['style']['fill'].upper()=='#20A040'
        assert text['style']['color'].upper()==label['style']['color'].upper()=='#FFFFFF'
        assert len(page['groups'])==2 and any(set(g['objectIds'])=={bg['id'],text['id']} for g in page['groups'])
        assert abs(text['geometry']['x']-bg['geometry']['x']-24)<.01 and abs(text['geometry']['width']-bg['geometry']['width']+56)<.01
        assert label['text']=='彩色标签\n第二行' and len(label['paragraphs'])==2
        assert abs(label['geometry']['x']-shape['geometry']['x']-16)<.01 and label['style']['valign']=='middle' and label['paragraphs'][0]['align']=='center'
        passed('WPS 填充色、白字、圆角、内边距、水平和垂直居中保留')
        def paper_pixel(x,y):
            return p.evaluate('''({x,y})=>{const c=document.querySelector('.slide-paper canvas'),s=c.width/1280;return [...c.getContext('2d').getImageData(Math.floor(x*s),Math.floor(y*s),1,1).data]}''',{'x':x,'y':y})
        g=shape['geometry'];assert paper_pixel(g['x']+5,g['y']+g['height']/2)[:3]==[32,160,64]
        p.get_by_role('button',name='圆角标签 文字',exact=True).dblclick();editor=p.get_by_label('画布文字编辑');expect(editor).to_be_visible()
        assert p.locator('.rich-text-shell').evaluate("e=>getComputedStyle(e).backgroundColor")=='rgba(0, 0, 0, 0)'
        assert editor.evaluate("e=>getComputedStyle(e).color")=='rgb(255, 255, 255)'
        # The canvas hides the previous text while the live DOM text remains over the colored shape.
        assert paper_pixel(label['geometry']['x']+label['geometry']['width']/2,label['geometry']['y']+label['geometry']['height']/2)[:3]==[32,160,64]
        editor.fill('白字标签可编辑');p.screenshot(path=str(root/'.local/office-text-editing.png'),full_page=True)
        editor.press('Control+Enter');until(lambda:any(e['text']=='白字标签可编辑' for e in elements()),'双击编辑白字时保留彩色背景，保存后仍可编辑')
        p.get_by_role('button',name='撤销',exact=True).click();until(lambda:any(e['text']=='彩色标签\n第二行' for e in elements()),'修改标签文字可以一次撤销且不删除背景')
        p.get_by_role('button',name='重做',exact=True).click();until(lambda:any(e['text']=='白字标签可编辑' for e in elements()),'重做保留标签组合和底色')
        # Readiness/cache must not keep an older clipboard payload.
        control.write_text('unsupported');assert 'unsupported' in fixture.stdout.readline()
        paste();until(lambda:len(elements())==8 and any(e.get('officeFallback') for e in elements()[-2:]) and elements()[-1]['text']=='Editable label','热启动的宿主进程读取新的剪贴板，复杂形状独立预览且文字可编辑')
        p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(elements())==6,'图片回退可一次撤销')
        p.reload(wait_until='networkidle');expect(p.get_by_role('button',name='圆角标签 文字',exact=True)).to_be_visible()
        p.screenshot(path=str(root/'.local/office-text-saved.png'),full_page=True)
        (root/'.local/office-text-export.pptx').write_bytes(api('/api/decks/'+deck_id+'/export.pptx',binary=True))
        assert not errors,errors;passed('刷新与实际 PPTX 导出保留底色标签，浏览器无异常')
        b.close()
    result={'checks':checks,'count':len(checks),'deckId':deck_id,'nativeMs':ms,'warmMedianMs':statistics.median(ms[1:]),'browserPasteAndSaveMs':paste_ms}
    (root/'.local/office-text-result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
    print('OFFICE TEXT RESULT',json.dumps(result,ensure_ascii=False),flush=True)
finally:
    if fixture.poll() is None:control.write_text('done')
    fixture.communicate(timeout=20);control.unlink(missing_ok=True)
