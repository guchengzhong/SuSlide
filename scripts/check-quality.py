"""Browser diagnosis, object navigation and immutable before/after previews on a new account."""
import json
import hashlib
from pathlib import Path
import subprocess
import urllib.request
import uuid
from playwright.sync_api import sync_playwright, expect

root=Path(__file__).resolve().parent.parent
output=root/'.local'/'quality'
output.mkdir(parents=True,exist_ok=True)
cookie='';opener=urllib.request.build_opener(urllib.request.ProxyHandler({}));checks=[]
def request(route,body=None):
    global cookie
    req=urllib.request.Request('http://127.0.0.1:3001'+route,data=None if body is None else json.dumps(body).encode(),headers={'Cookie':cookie,'Origin':'http://localhost:5173','Content-Type':'application/json'})
    with opener.open(req,timeout=30) as r:
        if r.headers.get('Set-Cookie'):cookie=r.headers['Set-Cookie'].split(';')[0]
        return json.load(r)
account=request('/api/auth/register',{'username':'quality_ui_'+uuid.uuid4().hex[:12],'name':'整稿质量验收','password':'Test-'+uuid.uuid4().hex})
user_id=account['user']['id'];deck=request('/api/decks',{'title':'整稿诊断与前后对比 · 独立验收'});deck_id=deck['id'];slide_id=deck['slides'][0]['id']
style={'fill':'#FFFFFF','stroke':'#17213B','strokeWidth':0,'color':'#17213B','fontFamily':'Noto Sans CJK SC','fontSizePt':24,'bold':False,'align':'left','opacity':1}
elements=[{'id':'title_'+uuid.uuid4().hex[:12],'type':'text','name':'标题','text':'项目进展与下一步计划','geometry':{'x':100,'y':80,'width':1000,'height':100,'rotation':0},'style':{**style,'fontSizePt':16}}, {'id':'body_'+uuid.uuid4().hex[:12],'type':'text','name':'正文','text':'保留事实与数据\n样本量 120\n当前进展 82%','geometry':{'x':100,'y':300,'width':1000,'height':20,'rotation':0},'style':style}]
deck=request(f'/api/decks/{deck_id}/operations',{'idempotencyKey':'seed_'+uuid.uuid4().hex,'readSet':[{'targetId':slide_id,'field':'elements','version':1}],'ops':[{'type':'addElement','slideId':slide_id,'element':e} for e in elements]})['deck']
agent=request(f'/api/decks/{deck_id}/agents',{'name':'诊断浏览器验收 Agent','slideIds':[slide_id]})
node="""
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
let input='';for await(const chunk of process.stdin)input+=chunk;const v=JSON.parse(input),c=new Client({name:'quality-browser',version:'1.0'});
try{await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:'Bearer '+v.token}}}));const r=await c.callTool({name:v.name,arguments:v.args});if(r.isError)throw Error(JSON.stringify(r));console.log(r.content.find(x=>x.type==='text').text)}finally{await c.close()}
"""
def tool(name,args):
    p=subprocess.run(['node','--input-type=module','-e',node],cwd=root,input=json.dumps({'token':agent['token'],'name':name,'args':args}),text=True,capture_output=True,check=True)
    return json.loads(p.stdout)
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch()
    context=browser.new_context(viewport={'width':1440,'height':1000});name,value=cookie.split('=',1);context.add_cookies([{'name':name,'value':value,'url':'http://localhost:5173'}]);context.add_init_script(f'localStorage.setItem("mappt.deck.{user_id}",{json.dumps(deck_id)})')
    page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)));page.goto('http://localhost:5173',wait_until='networkidle')
    page.get_by_role('button',name='Agent 工作区',exact=True).click();panel=page.locator('.quality-panel');panel.locator(':scope > summary').click()
    page.get_by_label('诊断用途').select_option('business');page.get_by_role('button',name='诊断正式稿',exact=True).click()
    expect(panel.get_by_text('文字超出文本框',exact=True)).to_be_visible();expect(panel.get_by_text('标题字号偏小',exact=True)).to_be_visible()
    assert request(f'/api/decks/{deck_id}')['revision']==deck['revision'];checks.append('网页整稿诊断展示测量依据，正式文稿保持原状态')
    row=panel.locator('[data-quality-issue="text-overflow"]');row.get_by_role('button',name='定位页面与对象').click();expect(page.locator('.ribbon-context-label')).to_contain_text('已选择 · 正文')
    checks.append('问题可定位到页面与目标对象')
    page.get_by_role('button',name='选择可修复项',exact=True).click();expect(page.get_by_role('button',name='交给 Agent 逐组修复',exact=False)).to_be_enabled()
    page.get_by_label('诊断用途').select_option('academic');expect(panel).to_contain_text('正式稿、用途或诊断规则已变化');expect(page.get_by_role('button',name='交给 Agent 逐组修复',exact=False)).to_be_disabled();page.get_by_label('诊断用途').select_option('business')
    report=request(f'/api/decks/{deck_id}/quality/reports')['reports'][0];checks.append('用途变化会阻止基于旧设置发起修复')
    state=tool('draft_begin',{'deckId':deck_id,'title':'质量修复浏览器样例','idempotencyKey':'begin_'+uuid.uuid4().hex})
    for i,issue in enumerate(report['analysis']['issues']):
        if not issue['repairable']:continue
        plan=tool('quality_repair_plan',{'deckId':deck_id,'reportId':report['id'],'issueId':issue['id'],'draftId':state['draftId']})
        if plan['ops']:state=tool('draft_update',{'deckId':deck_id,'draftId':state['draftId'],'expectedVersion':state['version'],'idempotencyKey':'fix_'+str(i),'label':issue['title'],'ops':plan['ops'],'readSet':plan['readSet']})
    state=tool('draft_finish',{'deckId':deck_id,'draftId':state['draftId'],'expectedVersion':state['version'],'idempotencyKey':'finish'})
    result=request(f'/api/proposals/{state["draftId"]}/apply',{'idempotencyKey':'apply_'+uuid.uuid4().hex,'expectedVersion':state['version']})
    expect(panel).to_contain_text('正式稿、用途或诊断规则已变化');page.get_by_role('button',name='对比当前正式稿',exact=True).click();comparison=page.get_by_label('质量前后对比');expect(comparison).to_contain_text('文字、数据和对象结构保留');expect(comparison).to_contain_text('新增 0')
    images=comparison.locator('img');expect(images).to_have_count(2);page.wait_for_function('Array.from(document.querySelectorAll(".quality-previews img")).every(i=>i.complete&&i.naturalWidth>0)')
    before=images.nth(0).screenshot();after=images.nth(1).screenshot();assert hashlib.sha256(before).digest()!=hashlib.sha256(after).digest();checks.append('前后对比包含已解决问题和真实固定预览，文字数据保持完整')
    page.screenshot(path=str(output/'browser-comparison.png'))
    page.reload(wait_until='networkidle');page.get_by_role('button',name='Agent 工作区',exact=True).click();page.locator('.quality-panel > summary').click();expect(page.get_by_label('历史诊断')).to_have_value(report['id']);checks.append('刷新后可恢复原诊断基线')
    page.set_viewport_size({'width':1280,'height':800});assert page.evaluate('document.documentElement.scrollWidth<=window.innerWidth');checks.append('较窄窗口下诊断面板和控件不横向溢出')
    assert not errors,errors;browser.close()
result={'deckId':deck_id,'reportId':report['id'],'checks':checks}
(output/'browser-result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2));print(json.dumps(result,ensure_ascii=False,indent=2))
