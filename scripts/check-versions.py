from browser_session import editor_context
"""Immutable versions, comparison, provenance, historical export and idempotent restore in browser."""
from pathlib import Path
import base64
import json
import re
import struct
import subprocess
import time
import urllib.request
import zipfile
import zlib
from playwright.sync_api import sync_playwright, expect
root=Path(__file__).resolve().parent.parent
env=dict(line.split('=',1) for line in (root/'.env').read_text().splitlines() if '=' in line);opener=urllib.request.build_opener(urllib.request.ProxyHandler({}));checks=[]
def request(path,body=None):
    r=urllib.request.Request('http://127.0.0.1:3001'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN'],'Content-Type':'application/json'});return json.loads(opener.open(r,timeout=20).read())
for _ in range(40):
    try:request('/health');break
    except Exception:time.sleep(.2)
def chunk(name,data):return struct.pack('>I',len(data))+name+data+struct.pack('>I',zlib.crc32(name+data)&0xffffffff)
pixels=b'\0'+bytes([230,50,50,255,40,190,90,255,45,90,220,255]);png=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',3,1,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(pixels))+chunk(b'IEND',b'')
asset=request('/api/assets',{'name':'历史版本原图.png','mime':'image/png','data':base64.b64encode(png).decode()});deck=request('/api/decks',{'title':'版本浏览与恢复验收'});deck_id=deck['id']
setup=r'''
import {createChart,createTable,defaultFooter,defaultLogoBox,defaultStyle,dependenciesFor,makeElement,themes} from '@suslide/document';
const [deckId,assetId]=process.argv.slice(1),root='http://127.0.0.1:3001',headers={Authorization:`Bearer ${process.env.SUSLIDE_EDITOR_TOKEN}`,'Content-Type':'application/json'};
async function call(path,data){const r=await fetch(root+path,{method:data?'POST':'GET',headers,body:data?JSON.stringify(data):undefined});const j=await r.json();if(!r.ok)throw new Error(JSON.stringify(j));return j;}
let deck=await call(`/api/decks/${deckId}`),n=0;const slideId=deck.slides[0].id;
async function apply(ops){deck=(await call(`/api/decks/${deckId}/operations`,{idempotencyKey:`seed_${crypto.randomUUID()}`,readSet:dependenciesFor(deck,ops),ops})).deck;}
const table=createTable('history_table',3,2,()=>`part_${++n}`,[['项目','数量'],['A','001'],['B','20']]);table.geometry={x:95,y:275,width:450,height:220,rotation:0};
const chart=createChart('history_chart','line',()=>`history_series`);chart.geometry={x:590,y:230,width:590,height:390,rotation:0};
await apply([{type:'addElement',slideId,element:makeElement({id:'history_title',type:'text',name:'标题',text:'历史原稿标题',geometry:{x:90,y:70,width:950,height:95,rotation:0},style:{...defaultStyle,fontSizePt:34,bold:true}})},
{type:'addElement',slideId,element:table},{type:'addElement',slideId,element:chart},{type:'addElement',slideId,element:makeElement({id:'history_picture',type:'image',name:'原图',assetId,geometry:{x:1040,y:85,width:120,height:80,rotation:0}})},
{type:'addElement',slideId,element:makeElement({id:'history_accent',type:'rect',name:'装饰线',geometry:{x:95,y:188,width:75,height:6,rotation:0}})},
{type:'groupElements',slideId,groupId:'history_group',name:'标题组合',objectIds:['history_title','history_accent']},
{type:'addSlide',slideId:'history_second',name:'保留页面',elements:[makeElement({id:'history_second_title',type:'text',name:'当前标题',text:'当前仍在编辑的页面'})]},
{type:'setFooter',footer:{...defaultFooter,text:'历史版本页脚',showOnFirstSlide:true,showSlideNumber:true}},{type:'setLogo',logo:{assetId,box:defaultLogoBox,opacity:.6,showOnFirstSlide:true}},{type:'setTheme',theme:themes[0]}]);
const originalDeck=deck,old=(await call(`/api/decks/${deckId}/versions`)).versions[0];
await apply([{type:'setText',slideId,objectId:'history_title',text:'人工修改后的标题'}]);const changed=(await call(`/api/decks/${deckId}/versions`)).versions[0];
for(let i=0;i<32;i++)await apply([{type:'renameDeck',title:`后续文稿 ${i+1}`}]);
await apply([{type:'deleteSlide',slideId}]);console.log(JSON.stringify({deck,originalDeck,oldVersion:old,changedVersion:changed,oldSlideId:slideId}));
'''
r=subprocess.run(['node','--env-file=.env','--import','tsx','--input-type=module','--eval',setup,deck_id,asset['id']],cwd=root,capture_output=True,text=True,timeout=90);assert r.returncode==0,r.stderr
fixture=json.loads(r.stdout);old=fixture['oldVersion'];old_slide=fixture['oldSlideId'];copy_title='历史稿恢复副本 '+deck_id[-6:]
def current():return request('/api/decks/'+deck_id)
def copy_current():return request('/api/decks/'+copy_id)
def passed(label):checks.append(label);print('PASS:',label,flush=True)
def until(predicate,label):
    end=time.time()+20
    while time.time()<end:
        if predicate():passed(label);return
        p.wait_for_timeout(100)
    p.screenshot(path=str(root/'.local/versions-failure.png'),full_page=True);raise AssertionError(label)
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch();context=editor_context(browser,viewport={'width':1600,'height':1000});context.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+')');p=context.new_page();errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.goto('http://localhost:5173',wait_until='networkidle')
    p.locator('.layer-row').filter(has_text='当前标题').first.click();before=current();p.get_by_role('button',name='查看版本记录',exact=True).click();d=p.get_by_role('dialog',name='版本记录',exact=True);expect(d.get_by_role('status')).to_contain_text('两个版本的内容一致');passed('状态栏打开正式版本记录和当前快照')
    expect(d.get_by_role('button',name='查看版本 2',exact=True)).to_have_count(0);d.get_by_role('button',name='加载更早版本',exact=True).click();d.get_by_role('button',name='查看版本 2',exact=True).click();expect(d.locator('.version-preview-heading').first).to_contain_text('历史版本 2');passed('版本分页可读取更早快照')
    d.get_by_label('版本比较页面',exact=True).select_option(old_slide);expect(d.locator('.version-page-absent')).to_be_visible();expect(d.locator('.version-changes')).to_contain_text('已删除');passed('历史中已删除的页面与当前缺页并排比较')
    p.wait_for_function('''()=>{const c=document.querySelector('.versions-dialog .version-preview canvas');if(!c)return false;const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<d.length;i+=4)if(Math.abs(d[i]-230)<4&&Math.abs(d[i+1]-50)<4&&Math.abs(d[i+2]-50)<4)n++;return n>40}''');passed('历史画布真实呈现原始图片资源')
    target=d.locator('.version-changes > button').filter(has_text='表格');target.click();expect(target).to_have_attribute('aria-pressed','true');passed('点击对象变化可定位历史页面中的对象');p.screenshot(path=str(root/'.local/versions-comparison.png'),full_page=True)
    d.get_by_label('版本对照目标',exact=True).select_option(old['id']);expect(d.get_by_role('status')).to_contain_text('两个版本的内容一致');expect(d.locator('.version-page-absent')).to_have_count(0);passed('两份固定历史版本可互相比对')
    d.get_by_label('版本对照目标',exact=True).select_option(fixture['changedVersion']['id']);expect(d.get_by_role('status')).to_contain_text('修改 1 个对象');expect(d.locator('.version-changes')).to_contain_text('文字/段落');passed('内容比较识别具体文字变化并忽略版本计数')
    d.get_by_label('版本对照目标',exact=True).select_option('current');assert current()==before;passed('浏览历史/比较/定位不修改正式文稿');p.evaluate("document.body.tabIndex=-1;document.body.focus()");p.keyboard.press('Delete');assert current()==before;d.focus();p.evaluate("document.body.removeAttribute('tabindex')");passed('版本窗口打开时焦点离开也不会删除后台正式对象')
    with p.expect_download() as download:d.get_by_role('button',name='导出该版本',exact=True).click()
    historical=root/'.local/versions-historical-browser.pptx';download.value.save_as(str(historical))
    with zipfile.ZipFile(historical) as z:
        xml=z.read('ppt/slides/slide1.xml').decode();assert '历史原稿标题' in xml and '人工修改后的标题' not in xml and '<a:tbl>' in xml and '<c:chart ' in xml and '<p:grpSp>' in xml
        assert len([n for n in z.namelist() if n.startswith('ppt/slides/slide') and n.endswith('.xml')])==2
        assert any(z.read(n)==png for n in z.namelist() if n.startswith('ppt/media/') and not n.endswith('/'))
    passed('单独导出旧版本，保留已删除页面、文字、原图及原生表格/图表/组合')
    probe=r'''
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const [deckId]=process.argv.slice(1),client=new Client({name:'version-probe',version:'0.1.0'});await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));
async function tool(name,args){const r=await client.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(c=>c.type==='text').text);}
try{const r=await tool('object_get',{deckId,slideId:'history_second',objectId:'history_second_title'});const proposal=await tool('proposal_create',{deckId,title:'Codex 修改来源验证',idempotencyKey:`version_${crypto.randomUUID()}`,readSet:[r.textDependency],ops:[{type:'setText',slideId:'history_second',objectId:'history_second_title',text:'Codex 获批版本'}]});console.log(JSON.stringify(proposal));}finally{await client.close();}
'''
    version_count_before=len(request('/api/decks/'+deck_id+'/versions?limit=100')['versions'])
    r=subprocess.run(['node','--env-file=.env','--input-type=module','--eval',probe,deck_id],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr;proposal=json.loads(r.stdout)
    assert len(request('/api/decks/'+deck_id+'/versions?limit=100')['versions'])==version_count_before;assert current()['revision']==before['revision'];passed('Agent 草稿尚未批准时不进入正式版本')
    result=request('/api/proposals/'+proposal['proposalId']+'/apply',{'idempotencyKey':'version_browser_apply'});revision=result['deck']['revision'];expect(d.get_by_role('button',name=f'查看版本 {revision}',exact=True)).to_contain_text('Codex');expect(d.get_by_role('button',name=f'查看版本 {revision}',exact=True)).to_contain_text('本地用户批准');expect(d.get_by_role('button',name='查看版本 2',exact=True)).to_have_attribute('aria-pressed','true');passed('获批 Agent 版本实时出现，保留作者/批准者和正在查看的旧版本')
    d.get_by_label('版本对照目标',exact=True).select_option(fixture['changedVersion']['id']);latest=current();e=latest['slides'][0]['elements'][0];request('/api/decks/'+deck_id+'/operations',{'idempotencyKey':'version_external_edit','readSet':[{'targetId':e['id'],'field':'text','version':e['fieldVersions']['text']}],'ops':[{'type':'setText','slideId':latest['slides'][0]['id'],'objectId':e['id'],'text':'另一会话最新编辑'}]});new_revision=latest['revision']+1
    expect(d.get_by_role('button',name=f'查看版本 {new_revision}',exact=True)).to_be_visible();expect(d.locator('.version-preview-heading').nth(1)).to_contain_text('对照版本 3');expect(d.get_by_role('status')).to_contain_text('修改 1 个对象');passed('对照固定历史版本时其他会话更新不改变对照内容')
    d.get_by_label('版本对照目标',exact=True).select_option('current');expect(d.locator('.version-preview-heading').nth(1)).to_contain_text(f'当前版本 {new_revision}');passed('切回当前文稿后比较使用实时新版本')
    source_before=current();d.get_by_label('恢复副本文稿名称',exact=True).fill(copy_title);captured={}
    def lost_response(route):
        response=route.fetch();assert response.ok;captured.update(response.json());route.fulfill(status=503,content_type='application/json',body=json.dumps({'message':'模拟恢复响应丢失，请重试'}))
    p.route('**/api/decks/*/versions/*/fork',lost_response);d.get_by_role('button',name='恢复为副本',exact=True).click();expect(d.get_by_role('alert')).to_contain_text('模拟恢复响应丢失');assert current()==source_before;passed('恢复响应丢失时保留版本/名称候选与原稿')
    p.unroute('**/api/decks/*/versions/*/fork',lost_response);d.get_by_role('button',name='恢复为副本',exact=True).click();expect(d).not_to_be_visible();copy_id=captured['deck']['id'];until(lambda:p.evaluate('localStorage.getItem("mappt.deck.local-editor")')==copy_id,'重试打开同一个恢复副本');expect(p.get_by_label('文稿名称',exact=True)).to_have_value(copy_title)
    assert len([x for x in request('/api/decks')['decks'] if x['title']==copy_title])==1;assert current()==source_before;restored=copy_current();assert restored['revision']==1 and len(restored['slides'])==2 and next(e for e in restored['slides'][0]['elements'] if e['id']=='history_title')['text']=='历史原稿标题';passed('幂等恢复只创建一个副本，当前原稿和其他会话内容保留')
    p.get_by_role('button',name='SuSlide 工作区',exact=True).click();expect(p.locator('.workspace-menu').get_by_role('button',name=copy_title,exact=True)).to_be_visible();p.get_by_role('button',name='SuSlide 工作区',exact=True).click();passed('恢复副本立即进入工作区文稿列表')
    p.get_by_role('button',name='查看版本记录',exact=True).click();d=p.get_by_role('dialog',name='版本记录',exact=True);expect(d.get_by_role('button',name='查看版本 1',exact=True)).to_contain_text('恢复副本');expect(d.get_by_role('button',name='查看版本 1',exact=True)).to_contain_text('恢复自 版本浏览与恢复验收 · 版本 2');d.press('Escape');passed('副本从版本 1 开始，保存来源文稿和历史版本')
    p.get_by_role('button',name='标题',exact=True).dblclick();edit=p.get_by_label('画布文字编辑',exact=True);edit.fill('副本后续编辑');edit.press('Control+Enter');until(lambda:next(e for e in copy_current()['slides'][0]['elements'] if e['id']=='history_title')['text']=='副本后续编辑','恢复副本中的组合文字仍可编辑')
    p.locator('.layer-row').filter(has_text='表格').first.click();p.get_by_role('button',name='编辑表格数据与样式',exact=True).click();t=p.get_by_role('dialog',name='编辑表格',exact=True);expect(t.get_by_label('第 2 行第 2 列',exact=True)).to_have_value('001');t.get_by_label('第 2 行第 2 列',exact=True).fill('009');t.get_by_role('button',name='应用表格修改',exact=True).click();until(lambda:next(e for e in copy_current()['slides'][0]['elements'] if e['id']=='history_table')['table']['rows'][1]['cells'][1]['text']=='009','恢复副本中的真实表格保留前导零并可继续编辑')
    p.locator('.layer-row').filter(has_text='折线图').first.click();p.get_by_role('button',name='编辑图表数据与样式',exact=True).click();c=p.get_by_role('dialog',name='编辑图表',exact=True);c.get_by_label('第 1 个分类系列 1 数值',exact=True).fill('100');c.get_by_label('第 1 个分类系列 1 数值',exact=True).press('Tab');c.get_by_role('button',name='应用图表修改',exact=True).click();until(lambda:next(e for e in copy_current()['slides'][0]['elements'] if e['id']=='history_chart')['chart']['series'][0]['values'][0]==100,'恢复副本中的原生图表数据可继续编辑')
    assert current()==source_before;old_after=request('/api/decks/'+deck_id+'/versions/'+old['id']);assert old_after['deck']==fixture['originalDeck'];passed('副本编辑不改变原稿或不可变历史快照')
    with p.expect_download() as download:p.get_by_role('button',name='导出 PPTX',exact=True).click()
    restored_pptx=root/'.local/versions-restored-browser.pptx';download.value.save_as(str(restored_pptx))
    with zipfile.ZipFile(restored_pptx) as z:
        xml=z.read('ppt/slides/slide1.xml').decode();assert '副本后续编辑' in xml and '>009<' in xml and '<p:grpSp>' in xml and '<a:tbl>' in xml and '<c:chart ' in xml;chart_parts=[n for n in z.namelist() if re.fullmatch(r'ppt/charts/chart\d+\.xml',n)];assert len(chart_parts)==1 and '<c:v>100</c:v>' in z.read(chart_parts[0]).decode()
    passed('恢复后导出保留编辑结果与原生组合/表格/图表及素材')
    failed_path='**/api/decks/'+copy_id+'/versions'
    def read_failure(route):route.fulfill(status=503,content_type='application/json',body=json.dumps({'message':'模拟版本读取失败'}))
    p.route(failed_path,read_failure);p.get_by_role('button',name='文件',exact=True).click();p.get_by_role('menuitem',name='版本记录',exact=True).click();d=p.get_by_role('dialog',name='版本记录',exact=True);expect(d.get_by_role('alert')).to_contain_text('模拟版本读取失败');p.unroute(failed_path,read_failure);d.get_by_role('button',name='重新读取版本',exact=True).click();expect(d.get_by_role('button',name='查看版本 1',exact=True)).to_be_visible();passed('版本读取失败后可重新读取并恢复正常预览');d.locator('.version-preview canvas').first.click(position={'x':10,'y':10});p.keyboard.press('Escape');expect(d).not_to_be_visible();p.get_by_role('tab',name='视图',exact=True).click();p.get_by_role('button',name='版本记录',exact=True).click();d=p.get_by_role('dialog',name='版本记录',exact=True);passed('文件菜单与视图功能区都提供版本入口');p.set_viewport_size({'width':1280,'height':800});assert p.evaluate('document.documentElement.scrollWidth<=innerWidth');p.screenshot(path=str(root/'.local/versions-restored-editor.png'),full_page=True);d.press('Escape');assert not errors,errors;browser.close()
(root/'.local/versions-check.json').write_text(json.dumps({'checks':checks,'deckId':deck_id,'copyDeckId':copy_id,'versionId':old['id']},ensure_ascii=False,indent=2)+'\n');print('Version browser checks complete:',len(checks),flush=True)
