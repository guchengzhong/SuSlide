"""Real browser-triggered Codex: scoped edit/review, queue/stop and generation from blank."""
from browser_session import editor_context
from pathlib import Path
import json
import subprocess
import time
import tomllib
import uuid
import zipfile
from playwright.sync_api import sync_playwright, expect

root=Path(__file__).resolve().parent.parent;nonce=uuid.uuid4().hex[:8];checks=[];errors=[];state={'taskIds':[]};out=root/'.local/tasks';out.mkdir(parents=True,exist_ok=True)
def save_state(): (out/'state.json').write_text(json.dumps(state,ensure_ascii=False,indent=2)+'\n')
def passed(label):checks.append(label);print('PASS:',label,flush=True)
def call(context,path,body=None,status=200):
    r=context.request.post('http://localhost:5173'+path,data=body,headers={'Origin':'http://localhost:5173'}) if body is not None else context.request.get('http://localhost:5173'+path)
    b=r.json();assert r.status==status,(path,r.status,b.get('message'));return b
def until(page,fn,label,seconds=20):
    end=time.time()+seconds
    while time.time()<end:
        if fn():passed(label);return
        page.wait_for_timeout(150)
    page.screenshot(path=str(out/'failure.png'),full_page=True);raise AssertionError(label)
def open_agent(page):page.locator('.right-tabs button').filter(has_text='Agent').click();expect(page.get_by_label('Codex 任务描述',exact=True)).to_be_visible()
def select_title(page):
    page.locator('.right-tabs button').filter(has_text='属性').click();page.locator('.layer-row').filter(has_text='任务标题').first.click();open_agent(page)
def task_card(page,id):return page.locator(f'[data-task-id="{id}"]')
def job(context,deck,id):return call(context,f'/api/decks/{deck}/tasks/{id}')
def terminal(page,context,deck,id):
    result={}
    def ready():
        result.update(job(context,deck,id));return result.get('status') not in ['queued','running']
    until(page,ready,'任务到达终止状态',seconds=330);return result
def remember(task):state['taskIds'].append(task['id']);save_state();return task
def runtime(id):
    script="import{pool}from'./apps/api/src/store.ts';const r=(await pool.query('SELECT t.runner_pid,a.execution_active FROM agent_tasks t JOIN agent_credentials a ON a.id=t.agent_id WHERE t.id=$1',[process.argv[1]])).rows[0];console.log(JSON.stringify(r));await pool.end();"
    r=subprocess.run(['node','--env-file=.env','--import','tsx','--input-type=module','--eval',script,id],cwd=root,capture_output=True,text=True,timeout=15);assert r.returncode==0,'Runtime metadata read failed';return json.loads(r.stdout)
def alive(pid):
    try:return Path(f'/proc/{pid}/stat').read_text().split()[2] not in ['Z','X']
    except OSError:return False
def trace(id):
    events=[]
    for line in (root/f'.local/codex-tasks/{id}/stdout.jsonl').read_text().splitlines():
        try:events.append(json.loads(line))
        except ValueError:pass
    return events
def assert_real(task):
    events=trace(task['id']);assert any(e.get('type')=='turn.completed' for e in events);items=[e['item'] for e in events if e.get('type')=='item.completed'];assert not any(i.get('type') in ['command_execution','file_change','web_search'] for i in items);tools=[i for i in items if i.get('type')=='mcp_tool_call'];assert tools and all(i['server']=='suslide_task' for i in tools);names=[i['tool'] for i in tools];assert 'proposal_validate' in names and 'proposal_create' in names;return names
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch()
    owner=editor_context(browser,viewport={'width':1600,'height':1000},permissions=['clipboard-read','clipboard-write']);profile=call(owner,'/api/auth/session');owner_id=profile['user']['id'];workspace=call(owner,'/api/workspaces',{'name':'真实 Codex 网页验收 '+nonce})['id'];deck=call(owner,'/api/decks',{'title':'网页任务真实验收 '+nonce,'workspaceId':workspace});deck_id=deck['id'];state.update(deckId=deck_id,workspaceId=workspace);save_state()
    setup=r'''
import{createTable,createChart,defaultStyle,dependenciesFor,makeElement}from'@suslide/document';const[id]=process.argv.slice(1),headers={Authorization:`Bearer ${process.env.SUSLIDE_EDITOR_TOKEN}`,'Content-Type':'application/json'},base='http://127.0.0.1:3001',d=await(await fetch(`${base}/api/decks/${id}`,{headers})).json();let n=0;const table=createTable('task_table',3,2,()=>`task_part_${++n}`,[['项目','数量'],['A','001'],['B','20']]),chart=createChart('task_chart','bar',()=>`task_series_${++n}`);table.geometry={x:90,y:140,width:450,height:280,rotation:0};chart.geometry={x:590,y:130,width:580,height:420,rotation:0};const ops=[{type:'addElement',slideId:d.slides[0].id,element:makeElement({id:'task_title',type:'text',name:'任务标题',text:'网页任务之前的标题',geometry:{x:90,y:90,width:1080,height:100,rotation:0},style:{...defaultStyle,fontSizePt:32,bold:true}})},{type:'addElement',slideId:d.slides[0].id,element:makeElement({id:'task_body',type:'text',name:'保留正文',text:'保留的人工正文',geometry:{x:95,y:260,width:1060,height:100,rotation:0}})},{type:'setNotes',slideId:d.slides[0].id,notes:'任务不修改的演讲者备注'},{type:'addSlide',slideId:'task_data',name:'保留数据页面',elements:[table,chart]}];const r=await fetch(`${base}/api/decks/${id}/operations`,{method:'POST',headers,body:JSON.stringify({idempotencyKey:'web_task_fixture',readSet:dependenciesFor(d,ops),ops})});if(!r.ok)throw new Error(await r.text());
'''
    r=subprocess.run(['node','--env-file=.env','--import','tsx','--input-type=module','--eval',setup,deck_id],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr;before=call(owner,f'/api/decks/{deck_id}');first=before['slides'][0]['id']
    contexts=[];users=[]
    for name,role in [('网页任务编辑者','editor'),('网页任务查看者','viewer')]:
        context=browser.new_context(viewport={'width':1600,'height':1000},permissions=['clipboard-read','clipboard-write']);u=call(context,'/api/auth/register',{'username':'web_task_'+uuid.uuid4().hex[:12],'name':name,'password':'Test-'+uuid.uuid4().hex})['user'];invite=call(owner,f'/api/workspaces/{workspace}/invites',{'role':role});call(context,'/api/invites/accept',{'token':invite['token']});contexts.append(context);users.append(u)
    editor,viewer=contexts;editor_id,viewer_id=[u['id'] for u in users];state.update(editorId=editor_id,viewerId=viewer_id);save_state();pages=[]
    for context,user_id in [(owner,owner_id),(editor,editor_id),(viewer,viewer_id)]:
        context.add_init_script('localStorage.setItem('+json.dumps('mappt.deck.'+user_id)+','+json.dumps(deck_id)+');localStorage.setItem('+json.dumps('mappt.workspace.'+user_id)+','+json.dumps(workspace)+');');page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.goto('http://localhost:5173',wait_until='networkidle');pages.append(page)
    po,p,pv=pages;select_title(p);p.get_by_label('Codex 任务范围',exact=True).select_option('objects');p.get_by_label('Codex 任务描述',exact=True).fill('刷新后保留的任务描述');p.reload(wait_until='networkidle');open_agent(p);expect(p.get_by_label('Codex 任务描述',exact=True)).to_have_value('刷新后保留的任务描述');expect(p.get_by_role('button',name='开始任务',exact=True)).to_be_disabled();passed('任务描述刷新保留，对象选择丢失后不静默扩大范围')
    select_title(p);task_prompt='只把“任务标题”文本改为“网页 Codex 修改已通过”。保留位置、样式、其他对象、其他页面和讲稿。先校验，再只提交一份修改提案，然后结束，等待用户批准。';p.get_by_label('Codex 任务描述',exact=True).fill(task_prompt);lost={'task':None,'payload':None}
    def lose(route):
        if route.request.method=='POST' and lost['task'] is None:lost['payload']=route.request.post_data_json;response=route.fetch();assert response.status==200;lost['task']=response.json();route.abort('failed')
        else:route.continue_()
    p.route(f'**/api/decks/{deck_id}/tasks',lose);p.get_by_role('button',name='开始任务',exact=True).click();until(p,lambda:lost['task'] is not None,'网页请求启动真实 Codex 执行');main=remember(lost['task']);p.unroute(f'**/api/decks/{deck_id}/tasks',lose);assert main['actor']['id']==editor_id and main['scope']['objectIds']==['task_title'];expect(task_card(p,main['id'])).to_be_visible();expect(p.get_by_label('Codex 任务描述',exact=True)).to_have_value('');assert len(call(editor,f'/api/decks/{deck_id}/tasks')['tasks'])==1;assert call(editor,f'/api/decks/{deck_id}/tasks',lost['payload'])['id']==main['id'];passed('响应丢失后实时事件找回同一个任务，重试不会重复调用模型')
    current=call(owner,f'/api/decks/{deck_id}');body=current['slides'][0]['elements'][1];call(owner,f'/api/decks/{deck_id}/operations',{'idempotencyKey':'human_during_task_'+nonce,'readSet':[{'targetId':body['id'],'field':'text','version':body['fieldVersions']['text']}],'ops':[{'type':'setText','slideId':first,'objectId':body['id'],'text':'并发人工编辑保留'}]});passed('Codex 工作期间另一成员仍能保存其他对象的正文')
    open_agent(pv);expect(pv.get_by_label('Codex 任务描述',exact=True)).to_have_attribute('readonly','');expect(pv.get_by_role('button',name='开始任务',exact=True)).to_be_disabled();expect(task_card(pv,main['id'])).to_be_visible();passed('查看者实时看到任务状态，但不能发起任务')
    ended=terminal(p,editor,deck_id,main['id']);assert ended['status']=='completed',ended.get('error');assert ended['proposalIds'];tools=assert_real(main);assert not runtime(main['id'])['execution_active'];assert call(owner,f'/api/decks/{deck_id}')['slides'][0]['elements'][0]['text']=='网页任务之前的标题';passed('真实 Codex 经隔离 MCP 读取/校验/提交后正常结束，未直接改正式稿')
    expect(p.locator('.canvas-mode')).to_contain_text('Agent 草稿预览');card=p.locator(f'[data-proposal-id="{ended["proposalIds"][0]}"]');expect(card).to_contain_text('网页任务之前的标题');expect(card).to_contain_text('网页 Codex 修改已通过');expect(card).to_contain_text('待审阅');p.screenshot(path=str(out/'live-draft.png'),full_page=True);passed('网页自动跟随本次任务，画布及提案显示具体前后变化')
    task_card(pv,main['id']).get_by_role('button',name='查看提案',exact=True).click();expect(pv.locator('.apply-button').first).to_be_disabled();passed('查看者可以查看草稿，批准仍需要编辑权限')
    p.reload(wait_until='networkidle');open_agent(p);expect(task_card(p,main['id'])).to_have_attribute('data-task-status','completed');expect(p.get_by_label('Codex 任务描述',exact=True)).to_have_value('');passed('刷新后任务结果、审阅链接与已确认提交状态保留')
    # Starting another task must not follow an unrelated old pending proposal.
    select_title(p);p.get_by_label('Codex 任务描述',exact=True).fill('读取当前页后给出检查建议，不提交提案。')
    with p.expect_response(lambda r:r.request.method=='POST' and r.url.endswith('/tasks')) as response:p.get_by_role('button',name='开始任务',exact=True).click()
    running=remember(response.value.json());until(p,lambda:job(editor,deck_id,running['id'])['status']=='running' and runtime(running['id'])['runner_pid'],'第二个任务真实进入执行中');pid=runtime(running['id'])['runner_pid'];assert alive(pid);expect(p.locator('.canvas-mode')).to_contain_text('正式文稿');passed('新任务只跟随自己的提案，不跳回旧任务草稿')
    p.get_by_label('Codex 任务描述',exact=True).fill('读取当前页，不修改。')
    with p.expect_response(lambda r:r.request.method=='POST' and r.url.endswith('/tasks')) as response:p.get_by_role('button',name='开始任务',exact=True).click()
    queued=remember(response.value.json());assert job(editor,deck_id,queued['id'])['status']=='queued';task_card(p,queued['id']).get_by_role('button',name='停止执行',exact=True).click();expect(task_card(p,queued['id'])).to_have_attribute('data-task-status','cancelled');assert not runtime(queued['id'])['execution_active'];assert not (root/f'.local/codex-tasks/{queued["id"]}').exists();passed('排队任务可停止，不启动模型进程或保留可用执行凭证')
    open_agent(po);po.locator('.task-list > .section-title button').click();expect(task_card(po,running['id'])).to_be_visible();task_card(po,running['id']).get_by_role('button',name='停止执行',exact=True).click();expect(task_card(po,running['id'])).to_have_attribute('data-task-status','cancelled');until(po,lambda:not alive(pid),'文稿所有者从前端停止另一成员的实际 Codex 进程');assert not runtime(running['id'])['execution_active'];assert call(owner,f'/api/decks/{deck_id}')['slides'][0]['elements'][0]['text']=='网页任务之前的标题';passed('停止执行保持正式稿，先前已经收到的待审提案仍保留')
    task_card(po,main['id']).get_by_role('button',name='查看提案',exact=True).click();card=po.locator(f'[data-proposal-id="{ended["proposalIds"][0]}"]');card.get_by_role('button',name='应用修改',exact=True).click();until(po,lambda:call(owner,f'/api/decks/{deck_id}')['slides'][0]['elements'][0]['text']=='网页 Codex 修改已通过','执行凭证结束后，用户仍可批准真实提案');saved=call(owner,f'/api/decks/{deck_id}');assert saved['slides'][0]['elements'][1]['text']=='并发人工编辑保留';assert saved['slides'][0]['elements'][0]['style']==before['slides'][0]['elements'][0]['style'];assert saved['slides'][0]['notes']==before['slides'][0]['notes'];assert saved['slides'][1]==before['slides'][1];latest=call(owner,f'/api/decks/{deck_id}/versions')['versions'][0];assert latest['sourceActor']['id']==main['agentId'] and latest['actor']['id']==owner_id;passed('人工批准保留并发正文/样式/其他页，历史记录真实 Agent 来源和批准者')
    with po.expect_download() as dl:po.locator('.app-header').get_by_role('button',name='导出 PPTX',exact=True).click()
    file=out/'edited-browser.pptx';dl.value.save_as(str(file))
    with zipfile.ZipFile(file) as z:
        xml=z.read('ppt/slides/slide1.xml').decode();data=z.read('ppt/slides/slide2.xml').decode();assert '网页 Codex 修改已通过' in xml and '并发人工编辑保留' in xml and '<a:tbl>' in data and '<c:chart ' in data
    passed('网页实际下载任务修改后的可编辑 PPTX，原生表格/图表保持')
    # A second genuine model run generates a small presentation from an empty document.
    p.get_by_role('button',name='文件',exact=True).click();p.get_by_role('menuitem',name='新建演示文稿',exact=True).click();expect(p.get_by_label('文稿名称',exact=True)).to_have_value('未命名演示');p.get_by_label('文稿名称',exact=True).fill('Codex 从空白生成验收 '+nonce);p.get_by_label('文稿名称',exact=True).press('Tab');expect(p.locator('.save-state')).to_contain_text('已保存');generated_id=p.evaluate('localStorage.getItem('+json.dumps('mappt.deck.'+editor_id)+')');assert generated_id!=deck_id;state['generatedDeckId']=generated_id;save_state();open_agent(p);p.get_by_label('Codex 任务范围',exact=True).select_option('deck');p.get_by_label('Codex 任务描述',exact=True).fill('在这份空白文稿生成两页中文项目进展演示。使用当前第一页作为封面，标题“项目进展”，副标题“团队周会”；只新增第二页，标题“本周交付”，包含原生可编辑的三行两列表格，内容为：项目/状态、编辑器/已完成、协作/进行中。采用简洁蓝白配色、清晰留白。不要删除或重建现有第一页，不改文稿名称。不使用图片。先校验，最后只提交一份覆盖全部生成内容的提案，等待用户批准。')
    with p.expect_response(lambda r:r.request.method=='POST' and r.url.endswith('/tasks')) as response:p.get_by_role('button',name='开始任务',exact=True).click()
    generated=remember(response.value.json());end=terminal(p,editor,generated_id,generated['id']);assert end['status']=='completed' and len(end['proposalIds'])==1,end.get('error');generation_tools=assert_real(generated);formal=call(editor,f'/api/decks/{generated_id}');assert len(formal['slides'])==1 and not formal['slides'][0]['elements'];candidate=call(editor,'/api/proposals/'+end['proposalIds'][0]);assert len(candidate['draft']['slides'])==2;assert any(e['type']=='table' for s in candidate['draft']['slides'] for e in s['elements']);passed('真实 Codex 从空白生成两页中文演示和原生表格，内容仍为待审草稿')
    generated_card=p.locator(f'[data-proposal-id="{end["proposalIds"][0]}"]');generated_card.get_by_role('button',name='应用修改',exact=True).click();until(p,lambda:len(call(editor,f'/api/decks/{generated_id}')['slides'])==2,'普通成员从网页批准完整生成提案');p.get_by_role('button',name='撤销',exact=True).click();until(p,lambda:len(call(editor,f'/api/decks/{generated_id}')['slides'])==1 and not call(editor,f'/api/decks/{generated_id}')['slides'][0]['elements'],'整份生成内容可以一次撤销');p.get_by_role('button',name='重做',exact=True).click();until(p,lambda:len(call(editor,f'/api/decks/{generated_id}')['slides'])==2,'重做恢复生成文稿与稳定对象 ID');gen=call(editor,f'/api/decks/{generated_id}');assert [s['id'] for s in gen['slides']]==[s['id'] for s in candidate['draft']['slides']];assert not runtime(generated['id'])['execution_active'];p.screenshot(path=str(out/'generated-editor.png'),full_page=True)
    with p.expect_download() as dl:p.locator('.app-header').get_by_role('button',name='导出 PPTX',exact=True).click()
    generated_file=out/'generated-browser.pptx';dl.value.save_as(str(generated_file))
    with zipfile.ZipFile(generated_file) as z:
        xml=''.join(z.read(n).decode() for n in z.namelist() if n.startswith('ppt/slides/slide') and n.endswith('.xml'));assert '项目进展' in xml and '本周交付' in xml and '<a:tbl>' in xml
    passed('从空白生成的文稿可下载为含中文文本与原生表格的 PPTX')
    p.set_viewport_size({'width':1280,'height':800});p.locator('.right-panel-content').evaluate('(e)=>e.scrollTop=0');assert p.evaluate('document.documentElement.scrollWidth<=innerWidth');assert p.locator('.right-sidebar').evaluate('(e)=>e.scrollWidth<=e.clientWidth');p.screenshot(path=str(out/'tasks-1280.png'),full_page=True);passed('1280 宽度任务表单、状态和审阅界面无横向溢出');assert not errors,errors;passed('真实任务、协作查看和生成流程无浏览器运行异常');browser.close()
state.update(checks=checks,model=main['model'],editTools=tools,generationTools=generation_tools,terminalCalls=0,completedModelRuns=2);(out/'result.json').write_text(json.dumps(state,ensure_ascii=False,indent=2)+'\n');print('Real Codex browser checks complete:',len(checks),flush=True)
