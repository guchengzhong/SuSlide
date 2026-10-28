"""Real multi-session page discussions, retained drafts, conflicts and MCP feedback flow."""
from pathlib import Path
import json
import subprocess
import time
import uuid
import zipfile
from playwright.sync_api import sync_playwright, expect

root=Path(__file__).resolve().parent.parent
nonce=uuid.uuid4().hex[:8];checks=[];errors=[]
def passed(label):checks.append(label);print('PASS:',label,flush=True)
def call(context,path,body=None,status=200):
    r=context.request.post('http://localhost:5173'+path,data=body,headers={'Origin':'http://localhost:5173'}) if body is not None else context.request.get('http://localhost:5173'+path)
    b=r.json();assert r.status==status,(path,r.status,b.get('message'));return b
def until(page,fn,label):
    end=time.time()+20
    while time.time()<end:
        if fn():passed(label);return
        page.wait_for_timeout(100)
    page.screenshot(path=str(root/'.local/comments-failure.png'),full_page=True);raise AssertionError(label)
def create(context,text,slide_id=None):return call(context,f'/api/decks/{deck_id}/comments',{'idempotencyKey':'comment_'+uuid.uuid4().hex,'action':{'type':'create','slideId':slide_id or slide1,'text':text,'anchorRevision':current()['revision']}})['thread']
def action(context,data):return call(context,f'/api/decks/{deck_id}/comments',{'idempotencyKey':'comment_'+uuid.uuid4().hex,'action':data})['thread']
def current():return call(owner,f'/api/decks/{deck_id}')
def thread(page,id):return page.locator(f'[data-thread-id="{id}"]')
def send(candidate):candidate.locator('..').get_by_role('button',name='发送',exact=True).click()
def open_comments(page):page.get_by_role('button',name='评论面板',exact=True).click();expect(page.get_by_label('新页面评论',exact=True)).to_be_visible()
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch()
    contexts=[];profiles=[]
    for name in ['评论所有者','评论作者','编辑成员','只读成员']:
        c=browser.new_context(viewport={'width':1600,'height':1000},permissions=['clipboard-read','clipboard-write']);u=call(c,'/api/auth/register',{'username':'comment_browser_'+uuid.uuid4().hex[:12],'name':name,'password':'Browser-'+uuid.uuid4().hex})['user'];contexts.append(c);profiles.append(u)
    owner,commenter,editor,viewer=contexts
    workspace=profiles[0]['defaultWorkspaceId']
    for c,role in [(commenter,'commenter'),(editor,'editor'),(viewer,'viewer')]:
        invite=call(owner,f'/api/workspaces/{workspace}/invites',{'role':role});call(c,'/api/invites/accept',{'token':invite['token']})
    d=call(owner,'/api/decks',{'title':'页面评论验收 '+nonce});deck_id=d['id'];slide1=d['slides'][0]['id'];slide2='comments_second_'+nonce;object_id='comment_title_'+nonce
    e={'id':object_id,'type':'text','name':'评论反馈标题','text':'保留的正式标题','geometry':{'x':95,'y':110,'width':1080,'height':110,'rotation':0},'style':{'fill':'#FFFFFF','stroke':'#536FE7','strokeWidth':0,'color':'#17213B','fontFamily':'Noto Sans CJK SC','fontSizePt':36,'bold':True,'align':'left','opacity':1}}
    call(owner,f'/api/decks/{deck_id}/operations',{'idempotencyKey':'seed_'+nonce,'readSet':[{'targetId':slide1,'field':'elements','version':d['slides'][0]['fieldVersions']['elements']},{'targetId':deck_id,'field':'slides','version':d['fieldVersions']['slides']}],'ops':[{'type':'addElement','slideId':slide1,'element':e},{'type':'addSlide','slideId':slide2,'name':'第二页','elements':[]}]})
    pages=[]
    for c,u in zip(contexts,profiles):
        c.add_init_script('localStorage.setItem('+json.dumps('mappt.deck.'+u['id'])+','+json.dumps(deck_id)+');localStorage.setItem('+json.dumps('mappt.workspace.'+u['id'])+','+json.dumps(workspace)+');')
        p=c.new_page();p.on('pageerror',lambda e:errors.append(str(e)));p.goto('http://localhost:5173',wait_until='networkidle');expect(p.get_by_label('文稿名称',exact=True)).to_have_value(d['title']);p.locator('.slide-thumbnail').first.click();open_comments(p);pages.append(p)
    p,pc,pe,pv=pages;before=current();version_count=len(call(owner,f'/api/decks/{deck_id}/versions')['versions'])
    pc.get_by_label('新页面评论',exact=True).fill('请把标题改为“用户反馈驱动的新标题”\n保留其他对象。');pc.get_by_label('新页面评论',exact=True).press('Control+Enter');expect(pc.locator('.comment-thread')).to_have_count(1)
    first=call(owner,f'/api/decks/{deck_id}/comments')['threads'][0];tid=first['id'];root_id=first['posts'][0]['id'];expect(thread(p,tid)).to_contain_text('用户反馈驱动的新标题');expect(thread(pe,tid)).to_be_visible();expect(thread(pv,tid)).to_be_visible();passed('评论者可发送中文多行讨论，所有者/编辑者/查看者会话实时同步')
    expect(p.locator('.slide-comment-count')).to_contain_text('1');assert current()==before;assert len(call(owner,f'/api/decks/{deck_id}/versions')['versions'])==version_count;passed('页面/面板未解决计数实时更新，评论不改变正文或历史版本')
    expect(pv.get_by_label('新页面评论',exact=True)).to_be_disabled();expect(thread(pv,tid).get_by_role('button',name='编辑',exact=True)).to_have_count(0);expect(thread(pe,tid).get_by_role('button',name='编辑',exact=True)).to_have_count(0);passed('读者只能阅读，编辑者不能改写他人评论')
    reply=thread(pe,tid).get_by_label('回复评论作者的讨论',exact=True);reply.fill('编辑者的回复');send(reply);expect(thread(pc,tid)).to_contain_text('编辑者的回复');passed('另一成员可在前端回复并实时显示真实作者')
    thread(pc,tid).get_by_role('button',name='编辑',exact=True).click();edit=thread(pc,tid).get_by_label('编辑评论',exact=True);edit.fill('自己的评论已编辑');thread(pc,tid).get_by_role('button',name='保存评论',exact=True).click();expect(thread(p,tid)).to_contain_text('自己的评论已编辑');passed('作者编辑评论后其他会话显示新内容和编辑标记')
    # Two tabs of the same person keep independent candidates and reject stale edits.
    pc2=commenter.new_page();pc2.on('pageerror',lambda e:errors.append(str(e)));pc2.goto('http://localhost:5173',wait_until='networkidle');pc2.locator('.slide-thumbnail').first.click();open_comments(pc2)
    thread(pc,tid).get_by_role('button',name='编辑',exact=True).click();thread(pc2,tid).get_by_role('button',name='编辑',exact=True).click();thread(pc2,tid).get_by_label('编辑评论',exact=True).fill('保留的旧编辑候选');thread(pc,tid).get_by_label('编辑评论',exact=True).fill('另一标签已保存的正文');thread(pc,tid).get_by_role('button',name='保存评论',exact=True).click();expect(thread(pc2,tid).locator('.comment-current-value')).to_contain_text('另一标签已保存的正文');thread(pc2,tid).get_by_role('button',name='保存评论',exact=True).click();expect(thread(pc2,tid).get_by_role('alert')).to_contain_text('已变化');expect(thread(pc2,tid).get_by_label('编辑评论',exact=True)).to_have_value('保留的旧编辑候选');passed('同账号跨标签编辑冲突保留候选，显示当前文字且拒绝覆盖')
    thread(pc2,tid).get_by_role('button',name='复制候选',exact=True).click();assert pc2.evaluate('navigator.clipboard.readText()')=='保留的旧编辑候选';thread(pc2,tid).get_by_role('button',name='取消候选',exact=True).click();pc2.close();passed('冲突候选可复制和主动取消')
    reply=thread(pc,tid).get_by_label('回复评论作者的讨论',exact=True);reply.fill('跨状态保留的回复候选');thread(pe,tid).get_by_role('button',name='解决讨论',exact=True).click();expect(thread(pc,tid)).to_contain_text('讨论状态已变化');expect(reply).to_have_value('跨状态保留的回复候选');expect(reply).to_be_disabled();passed('解决讨论时保留另一成员正在写的回复并阻止过期发送')
    pe.get_by_label('讨论状态筛选',exact=True).select_option('resolved');thread(pe,tid).get_by_role('button',name='重新打开讨论',exact=True).click();expect(thread(pc,tid).get_by_role('button',name='按当前状态继续回复',exact=True)).to_be_visible();thread(pc,tid).get_by_role('button',name='按当前状态继续回复',exact=True).click();send(reply);expect(thread(p,tid)).to_contain_text('跨状态保留的回复候选');passed('重开后由本人确认新状态，再发送保留的回复')
    thread(p,tid).get_by_role('button',name='删除评论作者的评论',exact=True).first.click();expect(thread(pc,tid).locator('.comment-text').first).to_have_text('此评论已删除');expect(thread(p,tid).get_by_role('button',name='恢复评论',exact=True)).to_be_visible();thread(p,tid).get_by_role('button',name='恢复评论',exact=True).click();expect(thread(pc,tid)).to_contain_text('另一标签已保存的正文');passed('所有者可删除/恢复他人评论，作者会话同步显示遮蔽或恢复正文')
    # Local candidate survives reload and keeps its original body revision anchor.
    draft=pc.get_by_label('新页面评论',exact=True);draft.fill('刷新后保留的新讨论');saved_revision=current()['revision'];pc.reload(wait_until='networkidle');open_comments(pc);expect(pc.get_by_label('新页面评论',exact=True)).to_have_value('刷新后保留的新讨论');passed('新讨论候选按账号/文稿保存在本地，刷新后恢复')
    state=current();call(owner,f'/api/decks/{deck_id}/operations',{'idempotencyKey':'body_'+nonce,'readSet':[{'targetId':object_id,'field':'text','version':state['slides'][0]['elements'][0]['fieldVersions']['text']}],'ops':[{'type':'setText','slideId':slide1,'objectId':object_id,'text':'后来的人工标题'}]});send(pc.get_by_label('新页面评论',exact=True));until(p,lambda:len(call(owner,f'/api/decks/{deck_id}/comments')['threads'])==2,'正文变化后发送候选仍锚定最初写评论时的页面版本');anchored=call(owner,f'/api/decks/{deck_id}/comments')['threads'][0];assert anchored['anchorRevision']==saved_revision
    thread(pc,anchored['id']).get_by_role('button',name='查看评论时页面',exact=True).click();dialog=pc.get_by_role('dialog',name='版本记录',exact=True);expect(dialog.locator('.version-preview-heading').first).to_contain_text(f'历史版本 {saved_revision}');expect(dialog.locator('.version-changes')).to_contain_text('文字/段落');dialog.get_by_role('button',name='关闭版本记录',exact=True).click();passed('从评论直接查看写作时的固定历史页面并对照当前稿')
    p.locator('.slide-thumbnail').nth(1).click();p.get_by_label('新页面评论',exact=True).fill('第二页的讨论');send(p.get_by_label('新页面评论',exact=True));expect(p.locator('.comment-thread')).to_have_count(1);p.get_by_label('评论页面范围',exact=True).select_option('all');expect(p.locator('.comment-thread')).to_have_count(3);thread(p,tid).locator('.comment-page').click();expect(p.locator('.slide-thumbnail').first).to_have_class('slide-thumbnail selected');passed('当前页/全部页筛选、跨页讨论定位接通')
    # Concurrent events for different threads must all be refreshed, even when React batches them.
    batch_threads=[create(editor,'批量初始 '+str(i)) for i in range(3)]
    for t in batch_threads:action(editor,{'type':'edit','threadId':t['id'],'postId':t['posts'][0]['id'],'text':'同时更新 '+t['id'],'expectedVersion':1})
    for t in batch_threads:expect(thread(p,t['id'])).to_contain_text('同时更新 '+t['id'])
    passed('短时间到达的多条不同讨论事件均更新，没有只刷新最后一条')
    # Lost response retries reuse the stored request id and must not duplicate the comment.
    count=len(call(owner,f'/api/decks/{deck_id}/comments')['threads']);attempt={'done':False}
    def lose(route):
        if route.request.method=='POST' and not attempt['done']:
            attempt['done']=True;route.fetch();route.abort('failed')
        else:route.continue_()
    pc.route(f'**/api/decks/{deck_id}/comments',lose);pc.get_by_label('新页面评论',exact=True).fill('响应丢失后的同一条评论');send(pc.get_by_label('新页面评论',exact=True));expect(pc.locator('.comment-compose').get_by_role('alert')).to_be_visible();pc.unroute(f'**/api/decks/{deck_id}/comments',lose);send(pc.get_by_label('新页面评论',exact=True));expect(pc.get_by_label('新页面评论',exact=True)).to_have_value('');assert len(call(owner,f'/api/decks/{deck_id}/comments')['threads'])==count+1;passed('写入成功但响应丢失后，前端重试只保留一条讨论')
    pc.get_by_label('新页面评论',exact=True).fill('降权后不能发送但候选保留');call(owner,f'/api/decks/{deck_id}/members/{profiles[1]["id"]}',{'role':'viewer'});expect(pc.get_by_label('新页面评论',exact=True)).to_be_disabled();expect(pc.get_by_label('新页面评论',exact=True)).to_have_value('降权后不能发送但候选保留');passed('正在写评论的成员降为查看者后立即只读并保留候选')
    call(owner,f'/api/decks/{deck_id}/members/{profiles[1]["id"]}',{'role':None});expect(pc.get_by_label('新页面评论',exact=True)).to_be_enabled();pc.locator('.comment-compose').get_by_role('button',name='取消候选',exact=True).click();passed('恢复评论权限后候选仍可操作')
    # A deleted page keeps discussion and pending text, without retargeting another page.
    pc.locator('.slide-thumbnail').nth(1).click();pc.get_by_label('新页面评论',exact=True).fill('第二页尚未发送候选');state=current();deleted=call(owner,f'/api/decks/{deck_id}/operations',{'idempotencyKey':'delete_'+nonce,'readSet':[{'targetId':deck_id,'field':'slides','version':state['fieldVersions']['slides']},{'targetId':slide2,'field':'all','version':state['slides'][1]['version']}],'ops':[{'type':'deleteSlide','slideId':slide2}]});expect(pc.locator('.comment-orphan')).to_contain_text('第二页尚未发送候选');passed('页面删除后新评论候选进入保留区，不自动改投其他页面')
    pc.get_by_label('评论页面范围',exact=True).select_option('all');expect(pc.locator('.comment-thread').filter(has_text='第二页的讨论')).to_contain_text('已删除页面');call(owner,f'/api/decks/{deck_id}/undo/{deleted["operation"]["id"]}',{'idempotencyKey':'undo_'+nonce});expect(pc.locator('.comment-orphan')).to_have_count(0);pc.locator('.slide-thumbnail').nth(1).click();expect(pc.get_by_label('新页面评论',exact=True)).to_have_value('第二页尚未发送候选');pc.locator('.comment-compose').get_by_role('button',name='取消候选',exact=True).click();passed('撤销删页后原讨论和候选重新挂回同一页面')
    # Actual MCP reads user feedback, creates visible proposal; only human approval changes body.
    credential=call(owner,f'/api/decks/{deck_id}/agents',{'name':'评论反馈 Agent','slideIds':[slide1]})
    probe=r'''
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
let input='';for await(const chunk of process.stdin)input+=chunk;const d=JSON.parse(input),c=new Client({name:'comment-feedback-browser',version:'1.0'});await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${d.token}`}}}));async function tool(name,args){const r=await c.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(x=>x.type==='text').text)}try{const feedback=await tool('comments_get',{deckId:d.deckId,threadId:d.threadId});if(!feedback.posts.length)throw new Error('Missing feedback');const o=await tool('object_get',{deckId:d.deckId,slideId:d.slideId,objectId:d.objectId});const p=await tool('proposal_create',{deckId:d.deckId,title:'根据用户讨论修改标题',idempotencyKey:`feedback_${crypto.randomUUID()}`,readSet:[o.textDependency],ops:[{type:'setText',slideId:d.slideId,objectId:d.objectId,text:'用户反馈驱动的新标题'}]});console.log(JSON.stringify({proposalId:p.proposalId}));}finally{await c.close()}
'''
    p.locator('.slide-thumbnail').first.click();before_mcp=current();r=subprocess.run(['node','--input-type=module','--eval',probe],input=json.dumps({'token':credential['token'],'deckId':deck_id,'slideId':slide1,'objectId':object_id,'threadId':tid}),cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr;assert current()==before_mcp
    p.locator('.right-tabs button').filter(has_text='Agent').click();card=p.get_by_test_id('proposal-card').filter(has_text='根据用户讨论修改标题');expect(card).to_contain_text('用户反馈驱动的新标题');expect(p.locator('.activity-section')).to_contain_text('读取讨论回复');passed('真实 MCP 读取评论反馈并提交可视草稿，正式标题等待人工批准')
    card.get_by_role('button',name='应用修改',exact=True).click();expect(card).to_contain_text('已应用');until(p,lambda:current()['slides'][0]['elements'][0]['text']=='用户反馈驱动的新标题','人工批准后正式正文更新，评论仍独立保留')
    open_comments(p);p.get_by_label('评论页面范围',exact=True).select_option('all');p.get_by_label('讨论状态筛选',exact=True).select_option('all');p.screenshot(path=str(root/'.local/comments-editor.png'),full_page=True)
    p.set_viewport_size({'width':1280,'height':800});expect(p.get_by_label('新页面评论',exact=True)).to_be_visible();assert p.locator('.right-sidebar').evaluate('(e)=>e.scrollWidth<=e.clientWidth');p.screenshot(path=str(root/'.local/comments-1280.png'),full_page=True);passed('1600/1280 宽度评论面板可用，筛选/发送/操作没有水平溢出')
    with p.expect_download() as dl:p.get_by_role('button',name='导出 PPTX',exact=True).click()
    file=root/'.local/comments-browser.pptx';dl.value.save_as(str(file))
    with zipfile.ZipFile(file) as z:
        assert 'ppt/commentAuthors.xml' in z.namelist();xml=z.read('ppt/comments/comment1.xml').decode();assert '另一标签已保存的正文' in xml and '编辑者的回复' in xml;assert '用户反馈驱动的新标题' in z.read('ppt/slides/slide1.xml').decode()
    passed('浏览器实际下载含原生评论/作者/回复文本的 PPTX，正式正文可编辑')
    assert not errors,errors;passed('所有评论会话无浏览器运行异常');browser.close()
(root/'.local/comments-check.json').write_text(json.dumps({'checks':checks,'deckId':deck_id,'workspaceId':workspace,'firstThreadId':tid},ensure_ascii=False,indent=2)+'\n');print('Comment browser checks complete:',len(checks),flush=True)
