from browser_session import editor_context, pending_edits, enable_draft_follow
"""Browser empty picture frames, native image editing, layouts, MCP image upload and review."""
from pathlib import Path
import base64
import json
import struct
import subprocess
import time
import urllib.request
import zipfile
import zlib
import xml.etree.ElementTree as ET
from playwright.sync_api import sync_playwright, expect
root=Path(__file__).resolve().parent.parent
env=dict(line.split('=',1) for line in (root/'.env').read_text().splitlines() if '=' in line)
opener=urllib.request.build_opener(urllib.request.ProxyHandler({})); checks=[]
def request(path,body=None,binary=False):
    r=urllib.request.Request('http://127.0.0.1:3001'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN'],'Content-Type':'application/json'})
    data=opener.open(r,timeout=15).read();return data if binary else json.loads(data)
def png(colors):
    def chunk(n,d):return struct.pack('>I',len(d))+n+d+struct.pack('>I',zlib.crc32(n+d)&0xffffffff)
    row=b'\0'+b''.join(bytes((*colors[min(len(colors)-1,x//100)],255)) for x in range(100*len(colors)))
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',100*len(colors),100,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(row*100))+chunk(b'IEND',b'')
source=root/'.local/picture-bands.png';source.write_bytes(png([(230,50,50),(40,190,90),(45,90,220)]));replacement=root/'.local/picture-replacement.png';replacement.write_bytes(png([(240,190,25)]))
deck=request('/api/decks',{'title':'图片占位符与常用版式验收'});deck_id=deck['id'];target_id=None
def current():return request('/api/decks/'+deck_id)
def page():return next(s for s in current()['slides'] if s['id']==target_id)
def picture():return next(e for e in page()['elements'] if e['id']==page()['layout']['slots']['picture'])
def passed(label):checks.append(label);print('PASS:',label,flush=True)
def until(predicate,label):
    end=time.time()+15
    while time.time()<end:
        if predicate():expect(p.locator('.save-state')).to_contain_text('已保存');passed(label);return
        p.wait_for_timeout(100)
    p.screenshot(path=str(root/'.local/picture-placeholders-failure.png'),full_page=True);print('Pending:',pending_edits(p),flush=True);raise AssertionError(label)
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch()
    context=editor_context(browser,viewport={'width':1440,'height':1000});context.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+')');p=context.new_page();errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.goto('http://localhost:5173',wait_until='networkidle')
    def new_layout(name):
        p.get_by_role('tab',name='插入',exact=True).click();p.get_by_role('button',name='更多版式',exact=True).click();p.get_by_role('menuitem',name=name,exact=True).click()
    p.get_by_role('tab',name='插入',exact=True).click();p.get_by_role('button',name='更多版式',exact=True).click()
    for name in ['空白','标题页','标题与正文','双栏内容','目录','章节页','图文介绍','结束页','数据汇报']:expect(p.get_by_role('menuitem',name=name,exact=True)).to_be_visible()
    p.keyboard.press('Escape');passed('新建菜单提供九种受控版式')
    new_layout('图文介绍');until(lambda:len(current()['slides'])==2,'新建图文页与正式图片占位符');target_id=current()['slides'][1]['id'];pid=picture()['id'];frame=picture()['geometry'];assert picture().get('emptyImage') and not picture().get('assetId')
    p.locator('.layer-row').filter(has_text='图片').first.click();expect(p.locator('.image-panel').get_by_role('button',name='裁剪图片',exact=True)).to_be_disabled();expect(p.locator('.image-panel').get_by_role('button',name='添加图片',exact=True)).to_be_enabled();passed('空图框显示添加图片，裁剪尚不可用')
    preview=request('/api/decks/'+deck_id+'/slides/'+target_id+'/preview',binary=True)
    white=p.evaluate('''data=>new Promise(resolve=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);const v=x.getImageData(0,0,c.width,c.height).data;let n=0;for(let j=0;j<v.length;j+=4)if(v[j]<250||v[j+1]<250||v[j+2]<250)n++;resolve(n===0)};i.src='data:image/png;base64,'+data;})''',base64.b64encode(preview).decode());assert white;passed('空图框的编辑提示不进入正式 PNG')
    def screen(x,y):
        b=p.locator('.slide-paper').bounding_box();s=b['width']/1280;return b['x']+x*s,b['y']+y*s
    with p.expect_file_chooser() as chooser:p.mouse.dblclick(*screen(frame['x']+frame['width']/2,frame['y']+frame['height']/2))
    chooser.value.set_files(str(source));until(lambda:bool(picture().get('assetId')),'双击空图框上传原图并填入同一对象');original_asset=picture()['assetId'];assert picture()['id']==pid and picture()['geometry']==frame and not picture().get('emptyImage')
    def pixel(x,y,color):
        p.wait_for_function('''({x,y,color})=>{const c=document.querySelector('.slide-paper canvas'),s=c.width/1280,v=c.getContext('2d').getImageData(Math.round(x*s),Math.round(y*s),1,1).data;return color.every((n,i)=>Math.abs(v[i]-n)<=3)}''',arg={'x':x,'y':y,'color':color})
    cx=frame['x']+frame['width']/2;cy=frame['y']+frame['height']/2;pixel(cx,cy,[40,190,90]);passed('真实图框画布显示已填入的图片像素')
    p.get_by_role('button',name='适应',exact=True).click();until(lambda:picture()['image']['fit']=='contain','图片占位符可切换适应留白');pixel(cx,frame['y']+10,[255,255,255]);pixel(frame['x']+50,cy,[230,50,50])
    p.locator('.image-panel').get_by_role('button',name='裁剪图片',exact=True).click();d=p.get_by_role('dialog',name='裁剪图片',exact=True)
    for label,value in [('裁剪x百分比','33.333'),('裁剪width百分比','33.333')]:d.get_by_label(label,exact=True).fill(value);d.get_by_label(label,exact=True).press('Tab')
    d.get_by_role('button',name='应用裁剪',exact=True).click();until(lambda:abs(picture()['image']['crop']['width']-1/3)<.001,'原生裁剪保留中间 ROI');pixel(frame['x']+10,cy,[255,255,255]);pixel(cx,cy,[40,190,90]);pixel(frame['x']+frame['width']-10,cy,[255,255,255]);passed('裁剪后留白不泄露原图左右两侧')
    p.get_by_label('旋转角度',exact=True).fill('30');p.get_by_label('旋转角度',exact=True).press('Tab');until(lambda:picture()['geometry']['rotation']==30,'图片占位符支持旋转')
    p.get_by_label('不透明度',exact=True).fill('50');p.get_by_label('不透明度',exact=True).press('Tab');until(lambda:picture()['style']['opacity']==.5,'图片占位符支持透明度');pixel(cx,cy,[148,223,173]);saved=picture()
    p.locator('.ribbon-panel').get_by_role('button',name='清空图框',exact=True).click();until(lambda:picture().get('emptyImage') and not picture().get('assetId'),'清空内容保留图片图框与角色');assert picture()['geometry']==saved['geometry'] and picture()['style']==saved['style'];expect(p.locator('.image-panel').get_by_role('button',name='裁剪图片',exact=True)).to_be_disabled()
    with p.expect_file_chooser() as chooser:p.locator('.image-panel').get_by_role('button',name='添加图片',exact=True).click()
    chooser.value.set_files(str(replacement));until(lambda:bool(picture().get('assetId')) and picture()['assetId']!=original_asset,'空图框可重新填入不同图片');assert picture()['id']==pid and picture()['geometry']==saved['geometry']
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:picture().get('emptyImage'),'撤销重新填图恢复空框')
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:picture().get('assetId')==original_asset and picture()['image']==saved['image'],'连续撤销恢复原图与裁剪');pixel(cx,cy,[148,223,173])
    p.get_by_role('button',name='锁定图片',exact=True).click();until(lambda:picture().get('locked'),'锁定图片占位符');expect(p.locator('.image-panel').get_by_role('button',name='替换图片',exact=True)).to_be_disabled()
    p.get_by_role('button',name='解锁图片',exact=True).click();until(lambda:not picture().get('locked'),'解锁图片占位符')
    p.get_by_role('button',name='锁定标题',exact=True).click();until(lambda:next(e for e in page()['elements'] if e['name']=='标题').get('locked'),'锁定未参与图片角色变化的标题')
    p.get_by_role('button',name='转为普通图片',exact=True).click();until(lambda:'picture' not in page()['layout']['slots'],'图片占位符可转为普通图片')
    p.get_by_role('button',name='解锁标题',exact=True).click();until(lambda:not next(e for e in page()['elements'] if e['name']=='标题').get('locked'),'图片转换不改变标题保护，解锁后可整体重排')
    p.get_by_role('tab',name='开始',exact=True).click();p.get_by_role('button',name='更改版式',exact=True).first.click();d=p.get_by_role('dialog',name='更改页面版式',exact=True);d.get_by_label('图片绑定',exact=True).select_option(pid);d.get_by_role('button',name='应用页面版式',exact=True).click();until(lambda:page()['layout']['slots'].get('picture')==pid,'已有图片可重新绑定到图文版式');assert picture()['assetId']==original_asset and picture()['image']==saved['image'] and picture()['geometry']['rotation']==0
    p.get_by_role('button',name='复制页面',exact=True).click();until(lambda:len(current()['slides'])==3,'复制页面保留已填图片角色');copy=current()['slides'][2];copy_picture=next(e for e in copy['elements'] if e['id']==copy['layout']['slots']['picture']);assert copy_picture['assetId']==original_asset and copy_picture['image']==saved['image'] and copy_picture['id']!=pid
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(current()['slides'])==2,'撤销图片页副本')
    p.locator('.layer-row').filter(has_text='图片').first.click();p.locator('.ribbon-panel').get_by_role('button',name='清空图框',exact=True).click();until(lambda:picture().get('emptyImage'),'清空后可复制空占位符页面')
    p.get_by_role('button',name='复制页面',exact=True).click();until(lambda:len(current()['slides'])==3,'空图片占位符随页面复制');copy=current()['slides'][2];assert next(e for e in copy['elements'] if e['id']==copy['layout']['slots']['picture']).get('emptyImage')
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(current()['slides'])==2,'撤销空图框页副本');p.get_by_role('button',name='撤销',exact=True).click();until(lambda:picture().get('assetId')==original_asset,'撤销清空恢复完整图片设置')
    p.reload(wait_until='networkidle');p.get_by_role('button',name='选择第 2 页',exact=True).click();p.locator('.layer-row').filter(has_text='图片').first.click();expect(p.get_by_label('图片显示方式',exact=True)).to_have_value('contain');passed('刷新保留原图、裁剪、角色和图框')
    for label,kind in [('目录','agenda'),('章节页','section'),('结束页','closing')]:new_layout(label);until(lambda:any(s.get('layout',{}).get('type')==kind for s in current()['slides']),'新建'+label+'版式')
    p.get_by_role('button',name='选择第 2 页',exact=True).click()
    probe=r'''
import {readFileSync} from 'node:fs';import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const [deckId,slideId,objectId]=process.argv.slice(1),client=new Client({name:'picture-slot-probe',version:'0.1.0'});await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));
async function tool(name,args){const r=await client.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(c=>c.type==='text').text);}
try{const asset=await tool('image_upload',{deckId,name:'agent-picture.png',mime:'image/png',data:readFileSync('.local/picture-replacement.png').toString('base64')});if(asset.width!==100||asset.height!==100)throw new Error('Missing upload dimensions');const r=await tool('object_get',{deckId,slideId,objectId});if(r.placeholderRole!=='picture'||!r.imageDependency)throw new Error('Missing picture role/version');const p=await tool('proposal_create',{deckId,title:'Agent 填入新图片',idempotencyKey:`picture_${crypto.randomUUID()}`,readSet:[r.imageDependency],ops:[{type:'setImage',slideId,objectId,image:{assetId:asset.id,crop:{x:0,y:0,width:1,height:1},fit:'cover'}}]});const v=await client.callTool({name:'slide_preview',arguments:{deckId,slideId,proposalId:p.proposalId}});if(v.isError||!v.content.some(c=>c.type==='image'))throw new Error('Missing preview');console.log(JSON.stringify({assetId:asset.id}));}finally{await client.close();}
'''
    def mcp():
        r=subprocess.run(['node','--env-file=.env','--input-type=module','--eval',probe,deck_id,target_id,pid],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr;return json.loads(r.stdout)['assetId']
    p.get_by_role('button',name='Agent 工作区',exact=True).click();enable_draft_follow(p);agent_asset=mcp();expect(p.get_by_text('Agent 草稿预览',exact=True)).to_be_visible();assert picture()['assetId']==original_asset;passed('真实 MCP 可上传图片并生成可见草稿，正式稿尚未改变')
    p.get_by_role('button',name='应用修改',exact=True).click();until(lambda:picture()['assetId']==agent_asset,'人工批准 Agent 图片占位符修改')
    enable_draft_follow(p);mcp();expect(p.get_by_text('Agent 草稿预览',exact=True)).to_be_visible()
    second=editor_context(browser,viewport={'width':1440,'height':1000});second.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+')');p2=second.new_page();p2.goto('http://localhost:5173',wait_until='networkidle');p2.get_by_role('button',name='选择第 2 页',exact=True).click();p2.locator('.layer-row').filter(has_text='图片').first.click();p2.locator('.image-panel').get_by_role('button',name='清空图框',exact=True).click()
    until(lambda:picture().get('emptyImage'),'另一会话清空了图片内容');p.get_by_role('button',name='应用修改',exact=True).click();expect(p.get_by_text('内容冲突',exact=True)).to_be_visible();assert picture().get('emptyImage');passed('旧 Agent 填图不会覆盖人工清空')
    p.get_by_role('button',name='返回正式稿',exact=True).click()
    p.get_by_role('button',name='属性',exact=True).click();p.locator('.layer-row').filter(has_text='图片').first.click()
    with p.expect_download() as download:p.get_by_role('button',name='导出 PPTX',exact=True).click()
    dest=root/'.local/picture-placeholders-browser.pptx';download.value.save_as(str(dest))
    with zipfile.ZipFile(dest) as package:
        ns={'p':'http://schemas.openxmlformats.org/presentationml/2006/main'};xml=ET.fromstring(package.read('ppt/slides/slide2.xml'));assert any(n.get('type')=='pic' for n in xml.findall('.//p:ph',ns))
    passed('空图框仍导出为原生图片占位符');p.screenshot(path=str(root/'.local/picture-placeholders-editor.png'),full_page=True)
    p.set_viewport_size({'width':1280,'height':800});assert p.evaluate('document.documentElement.scrollWidth<=innerWidth');assert not errors,errors;browser.close()
(root/'.local/picture-placeholders-check.json').write_text(json.dumps({'checks':checks,'deckId':deck_id},ensure_ascii=False,indent=2)+'\n');print('Picture placeholder browser checks complete:',len(checks),flush=True)
