from browser_session import editor_context
"""Browser shared Logo settings, native image pixels, global inheritance and MCP approval/conflict."""
from pathlib import Path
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
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}));checks=[]
def request(path,body=None):
    r=urllib.request.Request('http://127.0.0.1:3001'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN'],'Content-Type':'application/json'});return json.loads(opener.open(r,timeout=15).read())
def png(colors):
    def chunk(n,d):return struct.pack('>I',len(d))+n+d+struct.pack('>I',zlib.crc32(n+d)&0xffffffff)
    row=b'\0'+b''.join(bytes((*colors[x//100],255)) for x in range(100*len(colors)))
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',100*len(colors),100,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(row*100))+chunk(b'IEND',b'')
source=root/'.local/logo-stripes.png';source.write_bytes(png([(230,50,50),(40,190,90),(45,90,220)]));blue=root/'.local/logo-blue.png';blue.write_bytes(png([(20,140,210)]))
deck=request('/api/decks',{'title':'共享 Logo 验收'});deck_id=deck['id'];first_id=deck['slides'][0]['id']
request('/api/decks/'+deck_id+'/operations',{'idempotencyKey':'logo_pages','readSet':[{'targetId':deck_id,'field':'slides','version':1}],'ops':[{'type':'addSlide','slideId':'logo_second','name':'正文'}]})
def current():return request('/api/decks/'+deck_id)
def passed(label):checks.append(label);print('PASS:',label,flush=True)
def until(predicate,label):
    end=time.time()+15
    while time.time()<end:
        if predicate():expect(p.locator('.save-state')).to_contain_text('已保存');passed(label);return
        p.wait_for_timeout(100)
    p.screenshot(path=str(root/'.local/logo-failure.png'),full_page=True);raise AssertionError(label)
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch()
    context=editor_context(browser,viewport={'width':1440,'height':1000});context.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+')');p=context.new_page();errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.goto('http://localhost:5173',wait_until='networkidle')
    def open_logo():
        p.get_by_role('tab',name='设计',exact=True).click();p.get_by_role('button',name='整稿 Logo',exact=True).click();return p.get_by_role('dialog',name='整稿 Logo',exact=True)
    revision=current()['revision'];d=open_logo();d.get_by_label('Logo 图片文件',exact=True).set_input_files(str(source));expect(d.get_by_text('logo-stripes.png',exact=True)).to_be_visible();d.get_by_role('button',name='取消',exact=True).click();assert current()['revision']==revision and not current().get('logo');passed('上传与预览可取消，不修改正式稿')
    d=open_logo();d.get_by_label('Logo 图片文件',exact=True).set_input_files(str(source));expect(d.get_by_text('logo-stripes.png',exact=True)).to_be_visible();d.get_by_role('button',name='应用整稿 Logo',exact=True).click();until(lambda:bool(current().get('logo')),'统一设置整稿 Logo');asset_id=current()['logo']['assetId'];assert all(not s['elements'] for s in current()['slides'])
    def pixel(x,y,color):
        p.wait_for_function('''({x,y,color})=>{const c=document.querySelector('.slide-paper canvas'),s=c.width/1280,v=c.getContext('2d').getImageData(Math.round(x*s),Math.round(y*s),1,1).data;return color.every((n,i)=>Math.abs(v[i]-n)<=3)}''',arg={'x':x,'y':y,'color':color})
    pixel(1090,48,[230,50,50]);pixel(1140,48,[40,190,90]);pixel(1190,48,[45,90,220]);pixel(1140,25,[255,255,255]);passed('画布完整显示原始 Logo，图框留白保持透明')
    p.get_by_role('button',name='选择第 2 页',exact=True).click();pixel(1140,48,[40,190,90]);expect(p.locator('.layer-row')).to_have_count(0);passed('所有页面显示共享 Logo，不混入正文对象')
    d=open_logo();d.get_by_label('在首页显示 Logo',exact=True).uncheck();d.get_by_role('button',name='应用整稿 Logo',exact=True).click();until(lambda:current()['logo']['showOnFirstSlide'] is False,'Logo 可在首页隐藏')
    p.get_by_role('button',name='选择第 1 页',exact=True).click();pixel(1140,48,[255,255,255]);p.get_by_role('button',name='选择第 2 页',exact=True).click();pixel(1140,48,[40,190,90]);passed('首页隐藏不影响正文页 Logo')
    p.get_by_role('button',name='上移页面',exact=True).click();until(lambda:current()['slides'][0]['id']=='logo_second','页面重排后重新判断首页');pixel(1140,48,[255,255,255]);p.get_by_role('button',name='选择第 2 页',exact=True).click();pixel(1140,48,[40,190,90]);passed('Logo 首页显示规则随实际页序更新')
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:current()['slides'][0]['id']==first_id,'撤销排序恢复首页规则');p.get_by_role('button',name='选择第 2 页',exact=True).click()
    d=open_logo()
    for key,value in [('x',900),('y',40),('width',240),('height',100)]:d.get_by_label('Logo '+key,exact=True).fill(str(value))
    d.get_by_label('不透明度（%）',exact=True).fill('50');d.get_by_role('button',name='应用整稿 Logo',exact=True).click();until(lambda:current()['logo']['box']['width']==240 and current()['logo']['opacity']==.5,'自定义 Logo 位置、尺寸与透明度');pixel(1020,90,[148,223,173]);pixel(1020,42,[255,255,255]);passed('Logo 缩放保留原始比例与透明度')
    before=current()['logo'];p.get_by_role('button',name='添加页面',exact=True).click();until(lambda:len(current()['slides'])==3,'新页面自动继承整稿 Logo');assert current()['logo']==before;pixel(1020,90,[148,223,173]);p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(current()['slides'])==2,'撤销页面不改变 Logo 配置');p.get_by_role('button',name='选择第 2 页',exact=True).click()
    d=open_logo();d.get_by_role('button',name='移除整稿 Logo',exact=True).click();until(lambda:not current().get('logo'),'移除整稿 Logo');pixel(1020,90,[255,255,255]);p.get_by_role('button',name='撤销',exact=True).click();until(lambda:current().get('logo')==before,'一次撤销恢复完整 Logo 配置');pixel(1020,90,[148,223,173])
    d=open_logo();revision=current()['revision'];d.get_by_label('Logo x',exact=True).fill('1270');d.get_by_role('button',name='应用整稿 Logo',exact=True).click();expect(d.get_by_role('alert')).to_be_visible();assert current()['revision']==revision;d.get_by_role('button',name='取消',exact=True).click();passed('越界 Logo 图框明确提示且不写入')
    p.reload(wait_until='networkidle');d=open_logo();expect(d.get_by_label('Logo x',exact=True)).to_have_value('900');expect(d.get_by_label('不透明度（%）',exact=True)).to_have_value('50');expect(d.get_by_label('在首页显示 Logo',exact=True)).not_to_be_checked();d.press('Escape');passed('刷新后保留共享 Logo 与显示设置')
    probe=r'''
import {readFileSync} from 'node:fs';import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const deckId=process.argv[1],client=new Client({name:'logo-probe',version:'0.1.0'});await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));
async function tool(name,args){const r=await client.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(c=>c.type==='text').text);}
try{const r=await tool('presentation_inspect',{deckId});if(!r.logoDependency||!r.logo)throw new Error('Missing Logo version');const asset=await tool('image_upload',{deckId,name:'agent-logo.png',mime:'image/png',data:readFileSync('.local/logo-blue.png').toString('base64')});const p=await tool('proposal_create',{deckId,title:'Agent 更新整稿 Logo',idempotencyKey:`logo_${crypto.randomUUID()}`,readSet:[r.logoDependency],ops:[{type:'setLogo',logo:{...r.logo,assetId:asset.id}}]});const v=await client.callTool({name:'slide_preview',arguments:{deckId,slideId:r.slides[1].id,proposalId:p.proposalId}});if(v.isError||!v.content.some(c=>c.type==='image'))throw new Error('Missing preview');console.log(JSON.stringify({assetId:asset.id}));}finally{await client.close();}
'''
    def mcp():
        r=subprocess.run(['node','--env-file=.env','--input-type=module','--eval',probe,deck_id],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr;return json.loads(r.stdout)['assetId']
    p.get_by_role('button',name='Agent 工作区',exact=True).click();p.get_by_label('跟随 Agent',exact=True).click();new_asset=mcp();expect(p.get_by_text('Agent 草稿预览',exact=True)).to_be_visible();assert current()['logo']['assetId']==asset_id;pixel(1020,90,[138,198,233]);passed('MCP 上传的 Logo 在草稿中真实可见，批准前正式稿保持原样')
    p.get_by_role('button',name='应用修改',exact=True).click();until(lambda:current()['logo']['assetId']==new_asset,'人工批准 Logo 提案后统一更新所有页面')
    p.get_by_label('跟随 Agent',exact=True).click();mcp();expect(p.get_by_text('Agent 草稿预览',exact=True)).to_be_visible()
    second=editor_context(browser,viewport={'width':1440,'height':1000});second.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+')');p2=second.new_page();p2.goto('http://localhost:5173',wait_until='networkidle');p2.get_by_role('tab',name='设计',exact=True).click();p2.get_by_role('button',name='整稿 Logo',exact=True).click();p2.get_by_role('dialog',name='整稿 Logo',exact=True).get_by_role('button',name='移除整稿 Logo',exact=True).click();until(lambda:not current().get('logo'),'另一会话移除 Logo')
    p.get_by_role('button',name='应用修改',exact=True).click();expect(p.get_by_text('内容冲突',exact=True)).to_be_visible();assert not current().get('logo');passed('旧 Agent Logo 提案不覆盖人工新设置')
    p2.get_by_role('button',name='撤销',exact=True).click();until(lambda:current().get('logo',{}).get('assetId')==new_asset,'人工可撤销移除 Logo')
    p.get_by_role('button',name='属性',exact=True).click();p.get_by_role('button',name='选择第 2 页',exact=True).click();pixel(1020,90,[138,198,233]);assert all(not s['elements'] for s in current()['slides'])
    with p.expect_download() as download:p.get_by_role('button',name='导出 PPTX',exact=True).click()
    dest=root/'.local/logo-browser.pptx';download.value.save_as(str(dest))
    with zipfile.ZipFile(dest) as package:
        ns={'p':'http://schemas.openxmlformats.org/presentationml/2006/main'};first=ET.fromstring(package.read('ppt/slides/slide1.xml'));body=ET.fromstring(package.read('ppt/slides/slide2.xml'));assert not first.findall('.//p:pic',ns) and len(body.findall('.//p:pic',ns))==1;assert any(package.read(n)==blue.read_bytes() for n in package.namelist() if n.startswith('ppt/media/') and not n.endswith('/'))
    passed('PPTX 保留首页隐藏规则、原生 Logo 图片和上传原图字节');p.screenshot(path=str(root/'.local/logo-editor.png'),full_page=True);p.set_viewport_size({'width':1280,'height':800});assert p.evaluate('document.documentElement.scrollWidth<=innerWidth');assert not errors,errors;browser.close()
(root/'.local/logo-check.json').write_text(json.dumps({'checks':checks,'deckId':deck_id},ensure_ascii=False,indent=2)+'\n');print('Logo browser checks complete:',len(checks),flush=True)
