"""Task range recovery and a real Codex retry from a persisted failure fixture."""
from browser_session import editor_context
from pathlib import Path
import json
import subprocess
import time
from playwright.sync_api import sync_playwright, expect

root=Path(__file__).resolve().parent.parent;fixture=json.loads((root/'.local/tasks/state.json').read_text());deck_id=fixture['deckId'];workspace=fixture['workspaceId'];checks=[];errors=[]
def passed(label):checks.append(label);print('PASS:',label,flush=True)
seed=r'''
import{pool}from'./apps/api/src/store.ts';import{randomBytes,createHash}from'node:crypto';const[id]=process.argv.slice(1),d=(await pool.query('SELECT state FROM decks WHERE id=$1',[id])).rows[0].state,taskId='task_'+randomBytes(12).toString('hex'),agentId='agent_'+randomBytes(12).toString('hex'),scope={kind:'objects',slideId:d.slides[0].id,objectIds:['task_title']},now=new Date().toISOString(),record={id:taskId,deckId:id,agentId,actor:{id:'local-editor',name:'本地用户',role:'editor'},requestKey:'retry_fixture_'+randomBytes(8).toString('hex'),prompt:'仅读取“任务标题”的文字，原样报告。不要提交提案。',scope,targets:['任务标题'],status:'failed',version:1,model:'故障状态验收样例',createdAt:now,updatedAt:now,finishedAt:now,errorCode:'CODEX_NETWORK',error:'模拟已持久化的网络失败，用于验证前端重试'};await pool.query('BEGIN');try{await pool.query('INSERT INTO agent_credentials(id,name,token_hash,deck_id,created_by,slide_ids,object_ids,task_id,execution_active) VALUES($1,$2,$3,$4,$5,$6,$7,$8,false)',[agentId,'故障验收凭证',createHash('sha256').update(randomBytes(32)).digest('hex'),id,'local-editor',JSON.stringify([scope.slideId]),JSON.stringify(scope.objectIds),taskId]);await pool.query('INSERT INTO agent_tasks(id,deck_id,agent_id,created_by,idempotency_key,request_hash,record) VALUES($1,$2,$3,$4,$5,$6,$7)',[taskId,id,agentId,'local-editor',record.requestKey,'fixture',record]);await pool.query('COMMIT')}catch(e){await pool.query('ROLLBACK');throw e}console.log(JSON.stringify({taskId,scope,first:d.slides[0].id,second:d.slides[1].id}));await pool.end();
'''
r=subprocess.run(['node','--env-file=.env','--import','tsx','--input-type=module','--eval',seed,deck_id],cwd=root,capture_output=True,text=True,timeout=20);assert r.returncode==0,'Failure fixture could not be created';source=json.loads(r.stdout)
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch();ctx=editor_context(browser,viewport={'width':1280,'height':900});ctx.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+');localStorage.setItem("mappt.workspace.local-editor",'+json.dumps(workspace)+');');p=ctx.new_page();p.on('pageerror',lambda e:errors.append(str(e)));p.goto('http://localhost:5173',wait_until='networkidle');p.locator('.right-tabs button').filter(has_text='Agent').click();before=ctx.request.get(f'http://localhost:5173/api/decks/{deck_id}').json();count=len(ctx.request.get(f'http://localhost:5173/api/decks/{deck_id}/tasks').json()['tasks']);captured=[]
    def abort(route):
        if route.request.method=='POST':captured.append(route.request.post_data_json);route.abort('failed')
        else:route.continue_()
    p.route(f'**/api/decks/{deck_id}/tasks',abort);p.get_by_label('Codex 任务描述',exact=True).fill('范围恢复验收，不运行模型');p.get_by_label('Codex 任务范围',exact=True).select_option('pages');p.get_by_label('任务选择第 1 页',exact=True).uncheck();p.get_by_label('任务选择第 2 页',exact=True).check();p.get_by_role('button',name='开始任务',exact=True).click();expect(p.locator('.task-compose').get_by_role('alert')).to_be_visible();assert captured[-1]['scope']=={'kind':'pages','slideIds':[source['second']]};passed('指定页面勾选发送正确范围，传输失败保留描述和提交候选')
    p.locator('.slide-thumbnail').nth(1).click();p.get_by_role('button',name='重试提交',exact=True).click();expect(p.locator('.task-compose').get_by_role('alert')).to_be_visible();assert captured[-1]==captured[0];passed('切换当前页面后，未确认提交仍使用原范围和请求号')
    p.get_by_role('button',name='重新选择范围',exact=True).click();p.get_by_label('Codex 任务范围',exact=True).select_option('current');p.get_by_role('button',name='开始任务',exact=True).click();expect(p.locator('.task-compose').get_by_role('alert')).to_be_visible();assert captured[-1]['scope']=={'kind':'pages','slideIds':[source['second']]};assert captured[-1]['idempotencyKey']!=captured[0]['idempotencyKey'];passed('用户明确重选范围后，保留描述并创建新的提交编号')
    p.unroute(f'**/api/decks/{deck_id}/tasks',abort);p.get_by_role('button',name='清空',exact=True).click();assert len(ctx.request.get(f'http://localhost:5173/api/decks/{deck_id}/tasks').json()['tasks'])==count;passed('未到达服务端的范围恢复检查没有创建任务或调用模型')
    old=p.locator(f'[data-task-id="{source["taskId"]}"]');expect(old).to_have_attribute('data-task-status','failed')
    with p.expect_response(lambda r:r.request.method=='POST' and r.url.endswith('/tasks')) as response:old.get_by_role('button',name='重试任务',exact=True).click()
    task=response.value.json();assert task['id']!=source['taskId'] and task['scope']==source['scope'];passed('从失败记录一键重试，创建新任务并沿用原范围，未随当前页漂移')
    end=time.time()+330
    while time.time()<end:
        result=ctx.request.get(f'http://localhost:5173/api/decks/{deck_id}/tasks/{task["id"]}').json()
        if result['status'] not in ['queued','running']:break
        p.wait_for_timeout(150)
    assert result['status']=='completed',result.get('error');assert '网页 Codex 修改已通过' in result['summary'];assert ctx.request.get(f'http://localhost:5173/api/decks/{deck_id}').json()==before;passed('重试后的真实 Codex 正常读取原目标并结束，正式文稿保持不变')
    original=ctx.request.get(f'http://localhost:5173/api/decks/{deck_id}/tasks/{source["taskId"]}').json();assert original['status']=='failed' and original['version']==1;assert not errors,errors;p.screenshot(path=str(root/'.local/tasks/retry-ui.png'),full_page=True);passed('原失败历史不被覆盖，重试界面无浏览器异常');browser.close()
(root/'.local/tasks/retry-check.json').write_text(json.dumps({'checks':checks,'failureFixtureId':source['taskId'],'retriedTaskId':task['id'],'failureWasSeeded':True,'retryUsedRealCodex':True,'scope':source['scope']},ensure_ascii=False,indent=2)+'\n');print('Task retry checks complete:',len(checks),flush=True)
