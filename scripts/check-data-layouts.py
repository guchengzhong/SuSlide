from browser_session import editor_context
"""Real data layout, chart/table binding, undo/reset/copy and MCP review."""
from pathlib import Path
import json
import subprocess
import time
import urllib.request
import zipfile
from playwright.sync_api import sync_playwright, expect
root=Path(__file__).resolve().parent.parent
env=dict(line.split('=',1) for line in (root/'.env').read_text().splitlines() if '=' in line);opener=urllib.request.build_opener(urllib.request.ProxyHandler({}));checks=[]
def request(path,body=None):
    r=urllib.request.Request('http://127.0.0.1:3001'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+env['SUSLIDE_EDITOR_TOKEN'],'Content-Type':'application/json'});return json.loads(opener.open(r,timeout=15).read())
for _ in range(30):
    try:request('/health');break
    except Exception:time.sleep(.2)
deck=request('/api/decks',{'title':'数据页版式与原生数据验收'});deck_id=deck['id'];target_id=None
def current():return request('/api/decks/'+deck_id)
def page():return next(s for s in current()['slides'] if s['id']==target_id)
def obj(kind):return next(e for e in page()['elements'] if e['type']==kind)
def passed(label):checks.append(label);print('PASS:',label,flush=True)
def until(predicate,label):
    end=time.time()+15
    while time.time()<end:
        if predicate():expect(p.locator('.save-state')).to_contain_text('已保存');passed(label);return
        p.wait_for_timeout(100)
    p.screenshot(path=str(root/'.local/data-layouts-failure.png'),full_page=True);raise AssertionError(label)
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch();context=editor_context(browser,viewport={'width':1600,'height':1000});context.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+')');p=context.new_page();errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.goto('http://localhost:5173',wait_until='networkidle')
    p.get_by_role('tab',name='插入',exact=True).click();p.get_by_role('button',name='更多版式',exact=True).click();p.get_by_role('menuitem',name='数据汇报',exact=True).click();until(lambda:len(current()['slides'])==2,'新建数据页与真实可编辑示例图表');target_id=current()['slides'][1]['id'];assert page()['layout']['type']=='data' and obj('chart')['geometry']=={'x':400,'y':215,'width':785,'height':420,'rotation':0};chart_id=obj('chart')['id'];series_id=obj('chart')['chart']['series'][0]['id']
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(current()['slides'])==1,'新建数据页全部内容一次撤销');p.get_by_role('button',name='重做',exact=True).click();until(lambda:len(current()['slides'])==2,'重做恢复数据页与稳定系列 ID');assert obj('chart')['id']==chart_id and obj('chart')['chart']['series'][0]['id']==series_id
    p.locator('.layer-row').filter(has_text='标题').first.click();p.get_by_label('文字内容',exact=True).fill('季度业务汇报');p.get_by_label('文字内容',exact=True).press('Tab');until(lambda:any(e['text']=='季度业务汇报' for e in page()['elements']),'标题与真实图表可分别编辑');p.locator('.layer-row').filter(has_text='柱状图').first.click();expect(p.get_by_text('数据占位符',exact=True).first).to_be_visible()
    p.get_by_role('button',name='编辑图表数据与样式',exact=True).click();d=p.get_by_role('dialog',name='编辑图表',exact=True);d.get_by_label('第 1 个分类系列 1 数值',exact=True).fill('88');d.get_by_label('第 1 个分类系列 1 数值',exact=True).press('Tab');d.get_by_role('button',name='应用图表修改',exact=True).click();until(lambda:obj('chart')['chart']['series'][0]['values'][0]==88,'数据角色绑定图表可直接编辑系列')
    p.get_by_label('对象x',exact=True).fill('300');p.get_by_label('对象x',exact=True).press('Tab');until(lambda:obj('chart')['geometry']['x']==300,'数据图表可手工调整位置');p.get_by_role('tab',name='开始',exact=True).click();p.get_by_role('button',name='重置版式',exact=True).click();until(lambda:obj('chart')['geometry']['x']==400,'重置数据页恢复区域几何');assert obj('chart')['chart']['series'][0]['values'][0]==88;passed('重置保留真实图表数据与系列 ID')
    def layout_dialog():
        p.get_by_role('tab',name='开始',exact=True).click();p.get_by_role('button',name='更改版式',exact=True).first.click();return p.get_by_role('dialog',name='更改页面版式',exact=True)
    def apply_layout(d):d.get_by_role('button',name='应用页面版式',exact=True).click();expect(d).not_to_be_visible()
    before=current()['revision'];d=layout_dialog();d.get_by_role('button',name='版式标题与正文',exact=True).click();d.get_by_role('button',name='取消',exact=True).click();assert current()['revision']==before;passed('更改数据版式可预览取消')
    d=layout_dialog();d.get_by_role('button',name='版式标题与正文',exact=True).click();apply_layout(d);until(lambda:page()['layout']['type']=='content','切换普通版式保留原生图表对象');assert obj('chart')['chart']['series'][0]['values'][0]==88;p.get_by_role('button',name='撤销',exact=True).click();until(lambda:page()['layout']['type']=='data','一次撤销恢复数据角色绑定')
    p.get_by_role('tab',name='插入',exact=True).click();p.get_by_role('button',name='表格',exact=True).click();d=p.get_by_role('dialog',name='插入表格',exact=True);d.get_by_label('第 2 行第 2 列',exact=True).fill('001');d.get_by_role('button',name='插入表格',exact=True).click();until(lambda:any(e['type']=='table' for e in page()['elements']),'插入真实表格作为另一数据来源');table_id=obj('table')['id']
    d=layout_dialog();d.get_by_label('数据绑定',exact=True).select_option(table_id);apply_layout(d);until(lambda:page()['layout']['slots'].get('data')==table_id,'数据角色可从图表切换绑定表格');assert obj('chart')['chart']['series'][0]['values'][0]==88 and obj('table')['table']['rows'][1]['cells'][1]['text']=='001';passed('更换数据绑定保留原图表和表格全部数据')
    p.locator('.layer-row').filter(has_text='表格').first.click();expect(p.get_by_role('button',name='转为普通表格',exact=True)).to_be_visible();p.get_by_role('button',name='转为普通表格',exact=True).click();until(lambda:'data' not in page()['layout']['slots'],'数据元素可解除占位符绑定');p.get_by_role('button',name='撤销',exact=True).click();until(lambda:page()['layout']['slots'].get('data')==table_id,'撤销解绑恢复表格数据角色')
    p.get_by_role('button',name='复制页面',exact=True).click();until(lambda:len(current()['slides'])==3,'复制数据页保留数据角色并重建图表/表格子 ID');copy=current()['slides'][2];assert copy['layout']['slots']['data']!=table_id and next(e for e in copy['elements'] if e['id']==copy['layout']['slots']['data'])['type']=='table';p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(current()['slides'])==2,'撤销数据页副本')
    p.reload(wait_until='networkidle');p.get_by_role('button',name='选择第 2 页',exact=True).click()
    p.locator('.layer-row').filter(has_text='表格').first.click();expect(p.get_by_role('button',name='转为普通表格',exact=True)).to_be_visible();passed('刷新恢复真实数据角色与数据元素')
    probe=r'''
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';const [deckId,slideId,chartId]=process.argv.slice(1),client=new Client({name:'data-layout-probe',version:'0.1.0'});await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));async function tool(name,args){const r=await client.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(c=>c.type==='text').text);}try{const inspect=await tool('presentation_inspect',{deckId,slideId}),r=await tool('chart_data_get',{deckId,slideId,objectId:chartId}),page=inspect.slides[0];await tool('proposal_create',{deckId,title:'Agent 调整数据页与收入系列',idempotencyKey:`data_${crypto.randomUUID()}`,readSet:[...page.layoutDependencies,r.chartDependency,r.series[0].dataDependency],ops:[{type:'applyLayout',slideId,layout:{type:'data',slots:{...page.layout.slots,data:chartId}}},{type:'setChartSeries',slideId,objectId:chartId,seriesId:r.series[0].id,values:[101,102,103,104]}]});}finally{await client.close();}
'''
    def mcp():
        r=subprocess.run(['node','--env-file=.env','--input-type=module','--eval',probe,deck_id,target_id,chart_id],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr
    p.get_by_role('button',name='Agent 工作区',exact=True).click();p.get_by_label('跟随 Agent',exact=True).click();mcp();expect(p.get_by_text('Agent 草稿预览',exact=True)).to_be_visible();assert page()['layout']['slots'].get('data')==table_id and obj('chart')['chart']['series'][0]['values'][0]==88;passed('MCP 数据页排版与系列修改进入可见草稿');p.get_by_role('button',name='应用修改',exact=True).click();until(lambda:page()['layout']['slots'].get('data')==chart_id and obj('chart')['chart']['series'][0]['values'][0]==101,'批准后原子应用数据绑定和系列数据');assert obj('table')['table']['rows'][1]['cells'][1]['text']=='001'
    assert page()['elements'][-1]['id']==chart_id;passed('切换数据绑定将目标显示在旧表格上方并保留原对象')
    p.get_by_role('button',name='属性',exact=True).click()
    with p.expect_download() as download:p.get_by_role('button',name='导出 PPTX',exact=True).click()
    dest=root/'.local/data-layout-browser.pptx';download.value.save_as(str(dest))
    with zipfile.ZipFile(dest) as package:
        xml=package.read('ppt/slides/slide2.xml').decode();assert '<p:ph type="chart" idx="5"/>' in xml and '<a:tbl>' in xml and '季度业务汇报' in xml
    passed('导出数据版式保留原生图表占位符、表格和可编辑标题');p.screenshot(path=str(root/'.local/data-layout-editor.png'),full_page=True);assert not errors,errors;browser.close()
(root/'.local/data-layouts-check.json').write_text(json.dumps({'checks':checks,'deckId':deck_id},ensure_ascii=False,indent=2)+'\n');print('Data layout browser checks complete:',len(checks),flush=True)
