"""Notes drafts/save/conflicts/MCP review and real presenter/audience windows."""
from browser_session import editor_context
from pathlib import Path
import json
import subprocess
import time
import urllib.request
import uuid
import zipfile
from playwright.sync_api import sync_playwright, expect

root=Path(__file__).resolve().parent.parent;env=dict(line.split('=',1) for line in (root/'.env').read_text().splitlines() if '=' in line);opener=urllib.request.build_opener(urllib.request.ProxyHandler({}));nonce=uuid.uuid4().hex[:8];checks=[];errors=[]
def request(path,body=None):
    r=urllib.request.Request('http://127.0.0.1:3001'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN'],'Content-Type':'application/json'});return json.loads(opener.open(r,timeout=20).read())
def current():return request('/api/decks/'+deck_id)
def notes(text,slide_id=None):
    d=current();s=next(s for s in d['slides'] if s['id']==(slide_id or page1));return request(f'/api/decks/{deck_id}/operations',{'idempotencyKey':'notes_'+uuid.uuid4().hex,'readSet':[{'targetId':s['id'],'field':'notes','version':s['fieldVersions'].get('notes',1)}],'ops':[{'type':'setNotes','slideId':s['id'],'notes':text}]})
def passed(label):checks.append(label);print('PASS:',label,flush=True)
def until(page,fn,label):
    end=time.time()+20
    while time.time()<end:
        if fn():passed(label);return
        page.wait_for_timeout(100)
    page.screenshot(path=str(root/'.local/notes-failure.png'),full_page=True);raise AssertionError(label)
def show_notes(page):
    if not page.get_by_label('页面演讲者备注',exact=True).count():page.get_by_role('button',name='显示演讲者备注',exact=True).click()
    return page.get_by_label('页面演讲者备注',exact=True)
d=request('/api/decks',{'title':'备注与双窗口放映验收 '+nonce});deck_id=d['id'];page1=d['slides'][0]['id'];page2='notes_second_'+nonce;title='notes_title_'+nonce
seed=r'''
import {makeElement,dependenciesFor} from '@suslide/document';const [id,page2,title]=process.argv.slice(1),headers={Authorization:`Bearer ${process.env.SUSLIDE_EDITOR_TOKEN}`,'Content-Type':'application/json'},base='http://127.0.0.1:3001';const d=await(await fetch(`${base}/api/decks/${id}`,{headers})).json(),ops=[{type:'addElement',slideId:d.slides[0].id,element:makeElement({id:title,type:'text',name:'演示标题',text:'正式页面标题',geometry:{x:90,y:110,width:1100,height:100,rotation:0}})},{type:'addSlide',slideId:page2,name:'第二页',notes:'第二页演讲者专属提示',elements:[makeElement({id:'second_title_'+id,type:'text',text:'观众可见的第二页'})]}];const r=await fetch(`${base}/api/decks/${id}/operations`,{method:'POST',headers,body:JSON.stringify({idempotencyKey:'seed_notes',readSet:dependenciesFor(d,ops),ops})});if(!r.ok)throw new Error(await r.text());
'''
r=subprocess.run(['node','--env-file=.env','--import','tsx','--input-type=module','--eval',seed,deck_id,page2,title],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch();ctx=editor_context(browser,viewport={'width':1600,'height':1000},permissions=['clipboard-read','clipboard-write']);ctx.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+')');p=ctx.new_page();p.on('pageerror',lambda e:errors.append(str(e)));p.goto('http://localhost:5173',wait_until='networkidle');n=show_notes(p)
    n.fill('第一页面讲稿\n中文 & <重点>\n\n最后提醒');assert not current()['slides'][0].get('notes');p.locator('.slide-thumbnail').nth(1).click();expect(n).to_have_value('第二页演讲者专属提示');p.locator('.slide-thumbnail').first.click();expect(n).to_have_value('第一页面讲稿\n中文 & <重点>\n\n最后提醒');passed('备注候选逐页保留，切页不误写到其他页面')
    p.reload(wait_until='networkidle');n=show_notes(p);expect(n).to_have_value('第一页面讲稿\n中文 & <重点>\n\n最后提醒');passed('未保存备注按账号/文稿保存，刷新仍可继续编辑')
    n.press('Control+Enter');until(p,lambda:current()['slides'][0].get('notes')=='第一页面讲稿\n中文 & <重点>\n\n最后提醒','Ctrl＋Enter 保存中文多行备注');p.get_by_role('button',name='撤销',exact=True).click();until(p,lambda:current()['slides'][0].get('notes','')=='','备注可独立撤销');p.get_by_role('button',name='重做',exact=True).click();until(p,lambda:'最后提醒' in current()['slides'][0].get('notes',''),'备注可重做，正文标题保持不变');assert current()['slides'][0]['elements'][0]['text']=='正式页面标题'
    p.get_by_role('button',name='复制页面',exact=True).click();until(p,lambda:len(current()['slides'])==3,'复制页面同时复制演讲者备注');assert current()['slides'][1]['notes']==current()['slides'][0]['notes'];p.get_by_role('button',name='撤销',exact=True).click();until(p,lambda:len(current()['slides'])==2,'撤销页面副本保留原备注');p.locator('.slide-thumbnail').first.click()
    p.locator('.slide-thumbnail').nth(1).click();n.fill('删页时仍保留的备注候选');state=current();deleted=request(f'/api/decks/{deck_id}/operations',{'idempotencyKey':'notes_delete_'+nonce,'readSet':[{'targetId':deck_id,'field':'slides','version':state['fieldVersions']['slides']},{'targetId':page2,'field':'all','version':state['slides'][1]['version']}],'ops':[{'type':'deleteSlide','slideId':page2}]});expect(p.locator('.notes-orphan')).to_contain_text('删页时仍保留的备注候选');passed('删除页面保留备注候选并提供复制/放弃入口');request(f'/api/decks/{deck_id}/undo/{deleted["operation"]["id"]}',{'idempotencyKey':'notes_restore_'+nonce});expect(p.locator('.notes-orphan')).to_have_count(0);p.locator('.slide-thumbnail').nth(1).click();expect(n).to_have_value('删页时仍保留的备注候选');p.locator('.notes-panel').get_by_role('button',name='放弃候选',exact=True).click();expect(n).to_have_value('第二页演讲者专属提示');p.locator('.slide-thumbnail').first.click();passed('撤销删页后备注正文和原候选挂回稳定页面')
    n.fill('保留的旧备注编辑候选');notes('另一会话已经保存的新备注');expect(p.locator('.notes-conflict')).to_contain_text('备注已有新版本');expect(n).to_have_value('保留的旧备注编辑候选');p.get_by_role('button',name='保存备注',exact=True).click();until(p,lambda:current()['slides'][0]['notes']=='另一会话已经保存的新备注','旧备注基线保存被拒绝，另一会话正文不被覆盖');expect(n).to_have_value('保留的旧备注编辑候选');p.locator('.notes-panel').get_by_role('button',name='复制候选',exact=True).click();assert p.evaluate('navigator.clipboard.readText()')=='保留的旧备注编辑候选';p.locator('.notes-panel').get_by_role('button',name='放弃候选',exact=True).click();expect(n).to_have_value('另一会话已经保存的新备注');passed('备注冲突候选可复制/放弃，再从当前版本继续编辑')
    # Lost API response: formal event arrives, then retry the exact retained operation.
    lost={'done':False}
    def lose(route):
        if route.request.method=='POST' and not lost['done']:lost['done']=True;route.fetch();route.abort('failed')
        else:route.continue_()
    p.route(f'**/api/decks/{deck_id}/operations',lose);n.fill('响应丢失但已保存的备注');n.press('Control+Enter');until(p,lambda:current()['slides'][0]['notes']=='响应丢失但已保存的备注','备注响应丢失后仍从正式事件确认实际内容');p.unroute(f'**/api/decks/{deck_id}/operations',lose);revision=current()['revision'];p.locator('.save-state').click();expect(p.locator('.pending-popover')).to_be_visible();p.get_by_role('button',name='重试未确认请求',exact=True).click();expect(p.locator('.pending-popover')).to_contain_text('所有修改已确认保存');assert current()['revision']==revision;p.get_by_role('button',name='关闭待提交面板',exact=True).click();passed('备注不确定请求用原编号重试，不重复增加正文版本')
    # Agent note changes remain visible proposals; note pane automatically opens.
    probe=r'''
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';const [deckId,slideId]=process.argv.slice(1),c=new Client({name:'notes-browser-probe',version:'1.0'});await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));async function tool(name,args){const r=await c.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(x=>x.type==='text').text)}try{const n=await tool('slide_notes_get',{deckId,slideId}),proposal=await tool('proposal_create',{deckId,title:'Agent 补充讲稿',idempotencyKey:`note_${crypto.randomUUID()}`,readSet:[n.notesDependency],ops:[{type:'setNotes',slideId,notes:'Agent 候选讲稿\n只供演讲者阅读'}]});console.log(JSON.stringify(proposal))}finally{await c.close()}
'''
    p.get_by_role('button',name='关闭备注面板',exact=True).click();before=current();r=subprocess.run(['node','--env-file=.env','--input-type=module','--eval',probe,deck_id,page1],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr
    p.locator('.right-tabs button').filter(has_text='Agent').click();card=p.get_by_test_id('proposal-card').filter(has_text='Agent 补充讲稿');expect(card).to_contain_text('Agent 候选讲稿');card.get_by_role('button',name='查看草稿预览',exact=True).click();n=p.get_by_label('页面演讲者备注',exact=True);expect(n).to_have_value('Agent 候选讲稿\n只供演讲者阅读');expect(n).to_have_attribute('readonly','');assert current()==before;passed('MCP 备注提案逐项显示前后文字，预览自动打开只读备注面板')
    card.get_by_role('button',name='应用修改',exact=True).click();until(p,lambda:current()['slides'][0]['notes']=='Agent 候选讲稿\n只供演讲者阅读','用户批准后才保存 Agent 讲稿');expect(p.locator('.canvas-mode')).to_contain_text('正式文稿')
    n=show_notes(p);expect(n).not_to_have_attribute('readonly','');n.fill('最终第一页面讲稿中文 & <重点>\n第二段');n.press('Control+Enter');until(p,lambda:current()['slides'][0]['notes']=='最终第一页面讲稿中文 & <重点>\n第二段','回到正式稿后可继续编辑备注')
    old_version=request(f'/api/decks/{deck_id}/versions')['versions'][0];notes('稍后的演讲稿');p.get_by_role('button',name='查看版本记录',exact=True).click();vd=p.get_by_role('dialog',name='版本记录',exact=True);vd.get_by_role('button',name=f'查看版本 {old_version["revision"]}',exact=True).click();expect(vd.locator('.version-changes')).to_contain_text('演讲者备注');vd.locator('.version-notes').first.locator('summary').click();expect(vd.locator('.version-notes').first).to_contain_text('最终第一页面讲稿');vd.get_by_role('button',name='关闭版本记录',exact=True).click();passed('版本比较识别备注变化并可展开旧讲稿')
    notes('最终第一页面讲稿中文 & <重点>\n第二段');expect(n).to_have_value('最终第一页面讲稿中文 & <重点>\n第二段');n.fill('尚未保存的讲稿候选');p.get_by_role('tab',name='放映',exact=True).click();p.get_by_role('button',name='演讲者视图',exact=True).click();pv=p.get_by_role('dialog',name='演讲者视图',exact=True);expect(pv.get_by_role('region',name='当前页演讲者备注',exact=True)).to_contain_text('最终第一页面讲稿');expect(pv.get_by_role('region',name='当前页演讲者备注',exact=True)).not_to_contain_text('尚未保存');expect(pv.get_by_label('下一页预览',exact=True)).to_contain_text('下一页 · 2');passed('演讲者视图显示当前页/下一页与已保存讲稿，候选不会自动进入放映')
    with p.expect_popup() as popup:pv.get_by_role('button',name='打开观众窗口',exact=True).click()
    audience=popup.value;audience.on('pageerror',lambda e:errors.append(str(e)));stage=audience.get_by_label('观众放映画面',exact=True);expect(stage).to_have_attribute('data-slide-id',page1);expect(stage.locator('canvas')).to_have_count(1);assert '讲稿' not in audience.locator('body').inner_text() and '重点' not in audience.content();passed('真实独立观众窗口只渲染页面，不带讲稿/下一页/计时内容')
    pv.get_by_role('button',name='演讲者下一页',exact=True).click();expect(stage).to_have_attribute('data-slide-id',page2);expect(pv.get_by_role('region',name='当前页演讲者备注',exact=True)).to_have_text('第二页演讲者专属提示');audience.keyboard.press('ArrowLeft');expect(stage).to_have_attribute('data-slide-id',page1);passed('演讲者和观众窗口的方向键/按钮同步翻页，备注随页切换')
    audience.keyboard.press('b');expect(stage).to_have_attribute('data-black','true');expect(stage.locator('canvas')).to_have_count(0);pv.get_by_role('button',name='恢复观众画面',exact=True).click();expect(stage.locator('canvas')).to_have_count(1);passed('B 键黑屏与按钮恢复同步生效')
    pv.get_by_label('演讲者跳转页面',exact=True).select_option('1');expect(stage).to_have_attribute('data-slide-id',page2);p.keyboard.press('Home');expect(stage).to_have_attribute('data-slide-id',page1);p.keyboard.press('End');expect(stage).to_have_attribute('data-slide-id',page2);p.keyboard.press('ArrowRight');expect(pv.get_by_role('button',name='演讲者下一页',exact=True)).to_be_disabled();passed('跳页/Home/End 和首尾边界正确')
    p.keyboard.press('Home');notes('放映期间后台新保存的备注');expect(pv.get_by_role('region',name='当前页演讲者备注',exact=True)).to_contain_text('最终第一页面讲稿');expect(pv.get_by_role('region',name='当前页演讲者备注',exact=True)).not_to_contain_text('后台');passed('一次演讲固定在启动的正式版本，后台编辑不让讲稿或观众画面跳变')
    p.wait_for_timeout(1100);pv.get_by_role('button',name='暂停计时',exact=True).click();clock=pv.get_by_label('演讲计时',exact=True).inner_text();p.wait_for_timeout(1100);expect(pv.get_by_label('演讲计时',exact=True)).to_have_text(clock);pv.get_by_role('button',name='重置计时',exact=True).click();expect(pv.get_by_label('演讲计时',exact=True)).to_have_text('00:00:00');pv.get_by_role('button',name='继续计时',exact=True).click();passed('演讲计时可暂停/继续/重置')
    audience.get_by_role('button',name='观众窗口全屏',exact=True).click();audience.wait_for_function('Boolean(document.fullscreenElement)');passed('观众窗口可从自身按钮进入浏览器全屏');audience.evaluate('document.exitFullscreen()');audience.close();expect(pv.get_by_role('button',name='打开观众窗口',exact=True)).to_be_visible();passed('手动关闭观众窗口后演讲者可继续，并能重新打开')
    with p.expect_popup() as popup:pv.get_by_role('button',name='打开观众窗口',exact=True).click()
    audience=popup.value;expect(audience.get_by_label('观众放映画面',exact=True)).to_have_attribute('data-slide-id',page1);p.set_viewport_size({'width':1280,'height':800});p.screenshot(path=str(root/'.local/presenter-1280.png'),full_page=True);audience.screenshot(path=str(root/'.local/presenter-audience.png'));assert pv.evaluate('(e)=>e.scrollWidth<=e.clientWidth');passed('1280 宽度演讲者界面无横向溢出，观众窗口重开保持页码')
    before_keys=current();p.keyboard.press('Delete');assert current()==before_keys;audience.keyboard.down('Escape');expect(pv).not_to_be_visible();until(p,lambda:audience.is_closed(),'退出演讲者视图会关闭本次创建的观众窗口');passed('演讲快捷键不修改后台正式对象');expect(n).to_have_value('尚未保存的讲稿候选');p.locator('.notes-panel').get_by_role('button',name='放弃候选',exact=True).click();passed('演讲结束后仍保留演讲前未保存的备注候选')
    # Handle popup blocking without claiming a connected audience.
    p.evaluate('window.__notesOpen=window.open;window.open=()=>null');p.get_by_role('button',name='演讲者视图',exact=True).click();pv=p.get_by_role('dialog',name='演讲者视图',exact=True);pv.get_by_role('button',name='打开观众窗口',exact=True).click();expect(pv.get_by_role('alert')).to_contain_text('被浏览器拦截');pv.get_by_role('button',name='退出演讲者视图',exact=True).click();p.evaluate('window.open=window.__notesOpen;delete window.__notesOpen');passed('弹窗被拦截时明确提示并允许重试')
    export_notes = '最终第一页面讲稿中文 & <重点>\n第二段'
    notes(export_notes)
    expect(show_notes(p)).to_have_value(export_notes)
    p.set_viewport_size({'width':1600,'height':1000});p.get_by_role('button',name='演示',exact=True).click();expect(p.locator('.presentation-overlay')).to_be_visible();assert '讲稿' not in p.locator('.presentation-overlay').inner_text();p.keyboard.press('Escape');passed('普通放映继续可用且不显示演讲者备注')
    with p.expect_download() as dl:p.locator('.app-header').get_by_role('button',name='导出 PPTX',exact=True).click()
    file=root/'.local/notes-browser.pptx';dl.value.save_as(str(file))
    with zipfile.ZipFile(file) as z:
        assert '最终第一页面讲稿中文 &amp; &lt;重点&gt;' in z.read('ppt/notesSlides/notesSlide1.xml').decode();assert '讲稿' not in z.read('ppt/slides/slide1.xml').decode()
    passed('浏览器导出真实原生 notesSlide，讲稿不进入幻灯片正文');p.get_by_role('tab',name='视图',exact=True).click();expect(p.get_by_role('button',name='演讲者备注',exact=True)).to_be_visible();passed('状态栏、放映与视图选项卡均可进入备注/演讲准备');p.screenshot(path=str(root/'.local/notes-editor.png'),full_page=True)
    assert not errors,errors;passed('备注和双窗口放映无浏览器运行异常');browser.close()
(root/'.local/notes-check.json').write_text(json.dumps({'checks':checks,'deckId':deck_id,'firstSlideId':page1},ensure_ascii=False,indent=2)+'\n');print('Notes/presenter browser checks complete:',len(checks),flush=True)
