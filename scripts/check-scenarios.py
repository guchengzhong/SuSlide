"""Three full scenarios: isolated copies, browser/MCP edits and actual browser exports."""
from browser_session import editor_context
from pathlib import Path
import json
import subprocess
import time
import uuid
import zipfile
from playwright.sync_api import sync_playwright, expect

root=Path(__file__).resolve().parent.parent;manifest=json.loads((root/'.local/scenario-examples.json').read_text());out=root/'.local/scenarios';out.mkdir(parents=True,exist_ok=True);checks=[];errors=[]
def passed(label):checks.append(label);print('PASS:',label,flush=True)
def node(code,args=(),data=None):
    r=subprocess.run(['node','--env-file=.env','--import','tsx','--input-type=module','--eval',code,*args],input=json.dumps(data) if data is not None else None,cwd=root,capture_output=True,text=True,timeout=45)
    if r.returncode: (out/'private-error.log').write_text(r.stderr);(out/'private-error.log').chmod(0o600)
    assert r.returncode==0,'Scenario operation failed; see private local error log';return json.loads(r.stdout) if r.stdout.strip() else None
clone=r'''
import fs from'node:fs';import{makeElement,dependenciesFor}from'@suslide/document';const m=JSON.parse(fs.readFileSync('.local/scenario-examples.json','utf8')),base='http://127.0.0.1:3001',headers={Authorization:`Bearer ${process.env.SUSLIDE_EDITOR_TOKEN}`,'Content-Type':'application/json'};async function call(p,b){const r=await fetch(base+p,{method:b?'POST':'GET',headers,body:b?JSON.stringify(b):undefined});if(!r.ok)throw new Error((await r.json()).message);return r.json()}const w=await call('/api/workspaces',{name:'内部综合验收 '+crypto.randomUUID().slice(0,8)}),examples=[];
for(const e of m.examples){const source=(await call(`/api/decks/${e.deckId}/versions/${e.versionId}`)).deck,target=await call('/api/decks',{title:'综合验收副本｜'+e.title,workspaceId:w.id}),assetMap=new Map();const assetIds=[...new Set([source.logo?.assetId,...source.slides.flatMap(s=>s.elements.map(o=>o.assetId))].filter(Boolean))];for(const id of assetIds){const r=await fetch(base+'/api/assets/'+id,{headers});if(!r.ok)throw new Error('Source original image unavailable');const bytes=Buffer.from(await r.arrayBuffer()),a=await call('/api/assets',{deckId:target.id,name:'原图副本.png',mime:r.headers.get('content-type').split(';')[0],data:bytes.toString('base64')});const copy=await fetch(base+'/api/assets/'+a.id,{headers});if(!bytes.equals(Buffer.from(await copy.arrayBuffer())))throw new Error('Copied original bytes differ');assetMap.set(id,a.id)}
const elements=s=>s.elements.map(o=>makeElement({...structuredClone(o),...(o.assetId?{assetId:assetMap.get(o.assetId)}:{})})),first=source.slides[0],ops=[];if(source.theme)ops.push({type:'setTheme',theme:source.theme});ops.push({type:'renameSlide',slideId:target.slides[0].id,name:first.name},{type:'setBackground',slideId:target.slides[0].id,background:first.background,followTheme:first.themeBackground??null},{type:'setNotes',slideId:target.slides[0].id,notes:first.notes??''},...elements(first).map(element=>({type:'addElement',slideId:target.slides[0].id,element})));for(const g of first.groups??[])ops.push({type:'groupElements',slideId:target.slides[0].id,groupId:g.id,name:g.name,objectIds:g.objectIds});if(first.layout)ops.push({type:'setLayout',slideId:target.slides[0].id,layout:first.layout});for(const s of source.slides.slice(1))ops.push({type:'addSlide',slideId:s.id,name:s.name,background:s.background,themeBackground:s.themeBackground,notes:s.notes,layout:s.layout,elements:elements(s),groups:s.groups?.map(({version,...g})=>g)});if(source.footer)ops.push({type:'setFooter',footer:source.footer});if(source.logo)ops.push({type:'setLogo',logo:{...source.logo,assetId:assetMap.get(source.logo.assetId)}});
const d=(await call(`/api/decks/${target.id}/operations`,{idempotencyKey:'scenario_copy_'+crypto.randomUUID(),readSet:dependenciesFor(target,ops),ops})).deck;
for(let i=0;i<source.slides.length;i++){const a=await fetch(`${base}/api/decks/${source.id}/slides/${source.slides[i].id}/preview?versionId=${e.versionId}`,{headers}),b=await fetch(`${base}/api/decks/${d.id}/slides/${d.slides[i].id}/preview`,{headers});if(!a.ok||!b.ok||!Buffer.from(await a.arrayBuffer()).equals(Buffer.from(await b.arrayBuffer())))throw new Error('Copied scenario pixels differ')}
examples.push({...e,sourceDeckId:e.deckId,deckId:d.id,sourceVersionId:e.versionId,workspaceId:w.id,assets:Object.fromEntries(assetMap)});
}console.log(JSON.stringify({workspaceId:w.id,examples}));
'''
copies=node(clone);(out/'state.json').write_text(json.dumps(copies,ensure_ascii=False,indent=2)+'\n');passed('三类固定版本复制到独立验收空间，原图字节和全部页面渲染逐像素一致')
proposal=r'''
import{Client}from'@modelcontextprotocol/sdk/client/index.js';import{StreamableHTTPClientTransport}from'@modelcontextprotocol/sdk/client/streamableHttp.js';let input='';for await(const chunk of process.stdin)input+=chunk;const d=JSON.parse(input),c=new Client({name:'scenario-mcp-'+d.key,version:'1.0'});await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${d.token}`}}}));async function tool(name,args){const r=await c.callTool({name,arguments:args});if(r.isError)throw new Error('Scenario MCP tool failed');return JSON.parse(r.content.find(x=>x.type==='text').text)}try{const inspect=await tool('presentation_inspect',{deckId:d.deckId});let ops=[],readSet=[],slideId;
if(d.key==='report'){slideId='report_trend';const table=await tool('table_cells_get',{deckId:d.deckId,slideId,objectId:d.refs.table}),cell=table.cells.find(c=>c.rowIndex===1&&c.columnIndex===1),chart=await tool('chart_data_get',{deckId:d.deckId,slideId,objectId:d.refs.line}),s=chart.series[0],values=[...s.values];values[0]=19;ops=[{type:'setTableCell',slideId,objectId:d.refs.table,cellId:cell.id,text:'97'},{type:'setChartSeries',slideId,objectId:d.refs.line,seriesId:s.id,values}];const coverId=inspect.slides[0].id,cover=await tool('object_get',{deckId:d.deckId,slideId:coverId,objectId:'report_value_0'});ops.push({type:'setText',slideId:coverId,objectId:'report_value_0',text:'97'});readSet=[cell.textDependency,chart.chartDependency,s.dataDependency,cover.textDependency]}
else if(d.key==='teaching'){slideId='teach_flow';const group=await tool('object_get',{deckId:d.deckId,slideId,objectId:'teach_group_1'});ops=group.members.map(e=>({type:'setGeometry',slideId,objectId:e.id,geometry:{x:e.geometry.x+24}}));readSet=group.dependencies}
else{slideId='photo_story';const image=await tool('object_get',{deckId:d.deckId,slideId,objectId:d.refs.image});ops=[{type:'setImage',slideId,objectId:d.refs.image,image:{crop:{x:.14,y:.12,width:.72,height:.76}}}];readSet=[image.imageDependency]}
const validated=await tool('proposal_validate',{deckId:d.deckId,ops,readSet});if(!validated.valid)throw new Error('Scenario proposal did not validate');const p=await tool('proposal_create',{deckId:d.deckId,title:{report:'修订交付 96 → 97，保持周数据一致',teaching:'移动教学流程卡片，保持连接关系',pictures:'图文页面重新取景，保留原图'}[d.key],idempotencyKey:'scenario_'+crypto.randomUUID(),ops,readSet});console.log(JSON.stringify({proposalId:p.proposalId,slideId,slideIds:d.key==='report'?[inspect.slides[0].id,slideId]:[slideId],readSlides:inspect.slides.length}));}finally{await c.close()}
'''
def call(ctx,p,body=None):
    r=ctx.request.post('http://localhost:5173'+p,data=body,headers={'Origin':'http://localhost:5173'}) if body is not None else ctx.request.get('http://localhost:5173'+p);assert r.ok,(p,r.status);return r.json()
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch()
    for e in copies['examples']:
        ctx=editor_context(browser,viewport={'width':1600,'height':1000});ctx.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(e['deckId'])+');localStorage.setItem("mappt.workspace.local-editor",'+json.dumps(copies['workspaceId'])+');');p=ctx.new_page();p.on('pageerror',lambda error:errors.append(str(error)));p.goto('http://localhost:5173',wait_until='networkidle');expect(p.get_by_label('文稿名称',exact=True)).to_have_value('综合验收副本｜'+e['title']);before=call(ctx,f'/api/decks/{e["deckId"]}');assert len(before['slides'])==3;assert call(ctx,f'/api/decks/{e["deckId"]}/check')['warnings']==[]
        for i in range(3):
            p.locator('.slide-thumbnail').nth(i).click();p.wait_for_timeout(180);p.screenshot(path=str(out/f'{e["key"]}-page-{i+1}.png'),full_page=True)
        passed(e['key']+'：三页画布/缩略图/主题和备注可读取，无越界或溢出警告')
        p.get_by_role('button',name='演示',exact=True).click();expect(p.locator('.presentation-overlay')).to_be_visible();p.keyboard.press('Home');p.keyboard.press('ArrowLeft');p.keyboard.press('Escape');passed(e['key']+'：站内放映与退出可用')
        if e['key']=='report':
            table=next(x for x in before['slides'][1]['elements'] if x['id']==e['refs']['table']);line=next(x for x in before['slides'][1]['elements'] if x['id']==e['refs']['line']);assert sum(line['chart']['series'][0]['values'])==int(table['table']['rows'][1]['cells'][1]['text']);assert sum(next(x for x in before['slides'][2]['elements'] if x['id']==e['refs']['pie'])['chart']['series'][0]['values'])==100;passed('数据汇报：周数据与总数一致，构成比例合计 100%')
        elif e['key']=='teaching':
            text='\n'.join(x['text'] for s in before['slides'] for x in s['elements']);assert all(x in text for x in ['2','5','8','12','16','23','38','数据有序','O(log n)']);assert before['slides'][0]['notes'];passed('教学讲解：有序示例、比较路径、适用条件/复杂度与讲稿相互对应')
        else:
            images=[x for s in before['slides'] for x in s['elements'] if x['type']=='image'];assert len(images)>=5 and len(set(x['assetId'] for x in images))==3;assert any(s.get('layout',{}).get('type')=='picture' for s in before['slides']);passed('图文介绍：三张原创原图、画廊与图文占位符保持独立可编辑对象')
        p.locator('.right-tabs button').filter(has_text='Agent').click();p.get_by_role('button',name='跟随 Agent',exact=True).click();credential=call(ctx,f'/api/decks/{e["deckId"]}/agents',{'name':'综合场景验收 MCP','slideIds':None});result=node(proposal,data={**e,'token':credential['token']});e['proposalId']=result['proposalId'];assert call(ctx,f'/api/decks/{e["deckId"]}')==before;card=p.locator(f'[data-proposal-id="{result["proposalId"]}"]');expect(card).to_contain_text('待审阅');expect(p.locator('.canvas-mode')).to_contain_text('Agent 草稿预览');p.screenshot(path=str(out/f'{e["key"]}-proposal.png'),full_page=True);passed(e['key']+'：真实 MCP 修改具体数据/流程/裁剪，网页可视草稿且正式稿保持')
        card.get_by_role('button',name='应用修改',exact=True).click();end=time.time()+15
        while time.time()<end:
            if call(ctx,f'/api/proposals/{result["proposalId"]}')['status']=='applied':break
            p.wait_for_timeout(100)
        else:raise AssertionError('Scenario proposal not applied')
        after=call(ctx,f'/api/decks/{e["deckId"]}');assert after['revision']==before['revision']+1;assert all(s==before['slides'][i] for i,s in enumerate(after['slides']) if s['id'] not in result['slideIds']);assert call(ctx,f'/api/decks/{e["deckId"]}/check')['warnings']==[];call(ctx,f'/api/decks/{e["deckId"]}/agents/{credential["id"]}/revoke',{});passed(e['key']+'：人工批准后保存，范围外页面不受影响')
        if e['key']=='report':
            cover=next(x for x in after['slides'][0]['elements'] if x['id']=='report_value_0');table=next(x for x in after['slides'][1]['elements'] if x['id']==e['refs']['table']);line=next(x for x in after['slides'][1]['elements'] if x['id']==e['refs']['line']);assert int(cover['text'])==int(table['table']['rows'][1]['cells'][1]['text'])==sum(line['chart']['series'][0]['values'])==97
        elif e['key']=='teaching':
            old=next(x for x in before['slides'][1]['elements'] if x['id']==e['refs']['flow']);new=next(x for x in after['slides'][1]['elements'] if x['id']==e['refs']['flow']);assert new['geometry']['x']==old['geometry']['x']+24;assert next(x for x in after['slides'][1]['elements'] if x['id']==e['refs']['connector'])['connector']['end']['objectId']==new['id']
        else:
            old=next(x for x in before['slides'][2]['elements'] if x['id']==e['refs']['image']);new=next(x for x in after['slides'][2]['elements'] if x['id']==e['refs']['image']);assert new['assetId']==old['assetId'] and new['geometry']==old['geometry'] and new['image']['crop']=={'x':.14,'y':.12,'width':.72,'height':.76}
        p.reload(wait_until='networkidle');expect(p.get_by_label('文稿名称',exact=True)).to_have_value(after['title']);assert call(ctx,f'/api/decks/{e["deckId"]}')==after;passed(e['key']+'：刷新后完整内容和变更正确恢复')
        with p.expect_download() as download:p.locator('.app-header').get_by_role('button',name='导出 PPTX',exact=True).click()
        output=out/(e['key']+'.pptx');download.value.save_as(str(output))
        with zipfile.ZipFile(output) as z:
            xml=''.join(z.read(n).decode() for n in z.namelist() if n.startswith('ppt/slides/slide') and n.endswith('.xml'));assert len([n for n in z.namelist() if n.startswith('ppt/slides/slide') and n.endswith('.xml')])==3
            assert '<a:tbl>' in xml and '<c:chart ' in xml if e['key']=='report' else '<p:cxnSp>' in xml and '<p:grpSp>' in xml if e['key']=='teaching' else '<p:pic>' in xml and '<a:srcRect ' in xml
        e['export']=str(output);passed(e['key']+'：实际浏览器下载保持对应原生对象和三页内容');ctx.close()
    assert not errors,errors;passed('三类通用场景无浏览器运行异常');browser.close()
copies['checks']=checks;(out/'result.json').write_text(json.dumps(copies,ensure_ascii=False,indent=2)+'\n');print('Scenario browser/MCP checks complete:',len(checks),flush=True)
