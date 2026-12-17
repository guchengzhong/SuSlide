"""Browser checks for cross-task summaries, retrieval explanations and editable validity."""
import json
from pathlib import Path
import subprocess
import urllib.request
import uuid
from playwright.sync_api import sync_playwright, expect

root=Path(__file__).resolve().parent.parent
output=root/'.local'/'learning-v2'
output.mkdir(parents=True,exist_ok=True)
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
cookie=''
checks=[]
def request(route,body=None):
    global cookie
    req=urllib.request.Request('http://127.0.0.1:3001'+route,data=None if body is None else json.dumps(body).encode(),headers={'Cookie':cookie,'Origin':'http://localhost:5173','Content-Type':'application/json'})
    with opener.open(req,timeout=30) as response:
        if response.headers.get('Set-Cookie'):cookie=response.headers['Set-Cookie'].split(';')[0]
        return json.load(response)

account=request('/api/auth/register',{'username':'memory_ui_'+uuid.uuid4().hex[:12],'name':'跨任务经验验收','password':'Test-'+uuid.uuid4().hex})
user_id=account['user']['id']
deck=request('/api/decks',{'title':'个人经验 v2 · 浏览器验收'})
deck_id,slide_id=deck['id'],deck['slides'][0]['id']
object_id='title_'+uuid.uuid4().hex[:12]
element={'id':object_id,'type':'text','name':'标题','text':'跨任务经验验证','geometry':{'x':100,'y':100,'width':900,'height':110,'rotation':0},'style':{'fill':'#FFFFFF','stroke':'#17213B','strokeWidth':0,'color':'#17213B','fontFamily':'Noto Sans CJK SC','fontSizePt':36,'bold':False,'align':'left','opacity':1}}
deck=request(f'/api/decks/{deck_id}/operations',{'idempotencyKey':'seed_'+uuid.uuid4().hex,'readSet':[{'targetId':slide_id,'field':'elements','version':1}],'ops':[{'type':'addElement','slideId':slide_id,'element':element}]})['deck']
agent=request(f'/api/decks/{deck_id}/agents',{'name':'跨任务验收 Agent','slideIds':[slide_id]})
node="""
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
let input='';for await(const chunk of process.stdin)input+=chunk;const v=JSON.parse(input);
const c=new Client({name:'memory-browser',version:'1.0'});
try{await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:'Bearer '+v.token}}}));const r=await c.callTool({name:v.name,arguments:v.args});if(r.isError)throw Error(JSON.stringify(r));console.log(r.content.find(x=>x.type==='text').text)}finally{await c.close()}
"""
def tool(name,args):
    r=subprocess.run(['node','--input-type=module','-e',node],cwd=root,input=json.dumps({'token':agent['token'],'name':name,'args':args}),text=True,capture_output=True,check=True)
    return json.loads(r.stdout)
def seed_feedback(comment):
    context=tool('task_context',{'deckId':deck_id,'prompt':'美化封面标题'})
    p=tool('proposal_create',{'deckId':deck_id,'title':'封面标题反馈样例','contextId':context['id'],'idempotencyKey':'p_'+uuid.uuid4().hex,'readSet':[{'targetId':object_id,'field':'style','version':deck['slides'][0]['elements'][0]['fieldVersions']['style']}],'ops':[{'type':'setStyle','slideId':slide_id,'objectId':object_id,'style':{'bold':True}}]})
    return request(f'/api/decks/{deck_id}/learning/feedback',{'idempotencyKey':'f_'+uuid.uuid4().hex,'proposalId':p['proposalId'],'verdict':'needs_work','comment':comment,'scope':'user'})

first=seed_feedback('以后标题字号用28pt')
second=seed_feedback('标题字号保持28pt')
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch()
    ctx=browser.new_context(viewport={'width':1440,'height':1000})
    name,value=cookie.split('=',1)
    ctx.add_cookies([{'name':name,'value':value,'url':'http://localhost:5173'}])
    ctx.add_init_script(f'localStorage.setItem("mappt.deck.{user_id}",{json.dumps(deck_id)})')
    page=ctx.new_page();errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto('http://localhost:5173',wait_until='networkidle')
    page.get_by_role('button',name='Agent 工作区',exact=True).click()
    panel=page.locator('.learning-panel')
    panel.locator(':scope > summary').click()
    panel.get_by_text('跨任务经验总结 · 1',exact=True).click()
    expect(panel.locator('[data-knowledge-id]')).to_have_count(1)
    expect(panel.locator('[data-knowledge-id]')).to_contain_text('2 次任务 · 2 条记录')
    checks.append('两次任务同义反馈合并展示，来源记录仍可分别管理')
    page.get_by_label('经验检索试查').fill('美化封面标题')
    page.get_by_role('button',name='查看匹配依据',exact=True).click()
    expect(panel.locator('.learning-probe')).to_contain_text('对象角色匹配')
    expect(panel.locator('.learning-probe')).to_contain_text('2 次不同任务的重复证据')
    checks.append('网页试查显示角色匹配、跨任务证据和匹配分')
    page.screenshot(path=str(output/'memory-retrieval.png'))

    third=seed_feedback('标题字号用32pt')
    page.get_by_role('button',name='刷新技能与经验',exact=True).click()
    expect(panel.locator('[data-knowledge-id]')).to_have_count(2)
    expect(panel.get_by_text('存在 1 条相反建议，执行时按适用场景处理。',exact=True)).to_have_count(2)
    page.get_by_label('经验检索试查').fill('本次标题字号用30pt')
    page.get_by_role('button',name='查看匹配依据',exact=True).click()
    expect(panel.locator('.learning-probe')).to_contain_text('没有匹配的经验')
    panel.locator('.learning-probe').get_by_text('未采用原因 · 2',exact=True).click()
    expect(panel.locator('.learning-probe')).to_contain_text('与本次明确要求冲突')
    checks.append('相反偏好显示冲突，本次明确要求优先于两条历史偏好')

    row=panel.locator(f'[data-experience-id="{third["experienceId"]}"]')
    row.get_by_text('适用条件与有效期',exact=True).click()
    row.get_by_label('经验有效期').fill('2020-01-01')
    row.get_by_role('button',name='保存纠正',exact=True).click()
    expect(panel.get_by_role('status')).to_contain_text('经验已更新')
    page.get_by_label('经验检索试查').fill('美化标题')
    page.get_by_role('button',name='查看匹配依据',exact=True).click()
    expect(panel.locator('.learning-probe .learning-used')).to_contain_text('28pt')
    row.get_by_role('button',name='重新确认有效',exact=True).click()
    expect(panel.get_by_role('status')).to_contain_text('经验已更新')
    page.get_by_role('button',name='查看匹配依据',exact=True).click()
    expect(panel.locator('.learning-probe .learning-used')).to_contain_text('32pt')
    checks.append('有效期过后不再采用；重新确认恢复最新偏好')

    # A second tab/API edit must not discard an unfinished text correction.
    row.get_by_label('经验内容').fill('我正在输入的未提交候选')
    current=next(e for e in request(f'/api/decks/{deck_id}/learning')['experiences'] if e['id']==third['experienceId'])
    request(f'/api/learning/experiences/{current["id"]}',{'expectedVersion':current['version'],'summary':'来自另一处的最新偏好'})
    page.get_by_role('button',name='刷新技能与经验',exact=True).click()
    expect(row.get_by_label('经验内容')).to_have_value('我正在输入的未提交候选')
    expect(row).to_contain_text('这条经验已在别处更新')
    row.get_by_role('button',name='保存纠正',exact=True).click()
    expect(panel.get_by_role('alert')).to_contain_text('经验已更新，请刷新后重试')
    checks.append('并发修改保留本地输入，旧版本不能覆盖新经验')
    page.set_viewport_size({'width':1280,'height':800})
    assert panel.evaluate('(e)=>e.getBoundingClientRect().right<=window.innerWidth')
    assert page.evaluate('document.documentElement.scrollWidth<=window.innerWidth')
    checks.append('1280×800 窗口中经验面板控件保持可用且不横向溢出')
    page.screenshot(path=str(output/'memory-conflict.png'))
    assert not errors,errors
    browser.close()

result={'deckId':deck_id,'checks':checks}
(output/'browser-result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
print(json.dumps(result,ensure_ascii=False,indent=2))
