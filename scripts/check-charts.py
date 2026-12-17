from browser_session import editor_context
"""Browser chart data, types, paste, undo/copy/group and real MCP review/export."""
from pathlib import Path
import json
import re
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
deck=request('/api/decks',{'title':'原生图表与系列协作验收'});deck_id=deck['id'];slide_id=deck['slides'][0]['id']
def current():return request('/api/decks/'+deck_id)
def page():return current()['slides'][0]
def element():return next(e for e in page()['elements'] if e['type']=='chart')
def chart():return element()['chart']
def passed(label):checks.append(label);print('PASS:',label,flush=True)
def until(predicate,label):
    end=time.time()+15
    while time.time()<end:
        if predicate():expect(p.locator('.save-state')).to_contain_text('已保存');passed(label);return
        p.wait_for_timeout(100)
    p.screenshot(path=str(root/'.local/charts-failure.png'),full_page=True);raise AssertionError(label)
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch();context=editor_context(browser,viewport={'width':1600,'height':1000});context.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+')');p=context.new_page();errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.goto('http://localhost:5173',wait_until='networkidle')
    p.get_by_role('tab',name='插入',exact=True).click();p.get_by_role('button',name='图表',exact=True).click();d=p.get_by_role('dialog',name='插入图表',exact=True);rev=current()['revision'];d.get_by_label('图表标题',exact=True).fill('取消的候选');d.get_by_role('button',name='取消',exact=True).click();assert current()['revision']==rev and not page()['elements'];passed('插入图表预览/取消不改正式稿')
    p.get_by_role('button',name='图表',exact=True).click();d=p.get_by_role('dialog',name='插入图表',exact=True);d.get_by_role('button',name='粘贴数据',exact=True).click();d.get_by_label('粘贴图表数据',exact=True).fill('分类\t销售\t成本\n001\t120\t70\n二月\t-20\t0\n三月\t80.5\t35');d.get_by_role('button',name='更新图表数据',exact=True).click();d.get_by_label('图表标题',exact=True).fill('月度业务数据');d.get_by_label('显示数据标签',exact=True).check()
    bounds=d.locator('.chart-preview').bounding_box();legend=d.locator('.chart-preview svg text').filter(has_text='成本').bounding_box();assert legend and legend['y']+legend['height']<bounds['y']+bounds['height'] and legend['x']>bounds['x'];passed('候选图表完整缩放到预览框，底部图例可见')
    d.get_by_role('button',name='插入图表',exact=True).click();until(lambda:len(page()['elements'])==1,'粘贴正负数/小数与零创建原生柱状图');assert chart()['categories']==['001','二月','三月'] and chart()['series'][0]['values']==[120,-20,80.5];object_id=element()['id'];series_ids=[s['id'] for s in chart()['series']]
    p.locator('.layer-row').first.click();expect(p.get_by_role('tab',name='图表工具',exact=True)).to_have_attribute('aria-selected','true');expect(p.get_by_label('旋转角度',exact=True)).to_be_disabled();passed('图表专属工具区与原生旋转约束')
    p.wait_for_function('''()=>{const c=document.querySelector('.slide-paper canvas'),d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<d.length;i+=4)if(d[i]===83&&d[i+1]===111&&d[i+2]===231)n++;return n>500}''');passed('实际画布绘制系列柱形与颜色');p.screenshot(path=str(root/'.local/chart-bar-editor.png'),full_page=True)
    def open_chart():
        p.locator('.layer-row').first.click();p.get_by_role('button',name='编辑图表数据与样式',exact=True).click();return p.get_by_role('dialog',name='编辑图表',exact=True)
    def apply_dialog(d):d.get_by_role('button',name='应用图表修改',exact=True).click()
    d=open_chart();before=chart();d.get_by_label('系列 1 名称',exact=True).fill('取消的系列');d.press('Escape');assert chart()==before;passed('Escape 放弃图表候选数据')
    g=element()['geometry'];b=p.locator('.slide-paper').bounding_box();s=b['width']/1280;p.mouse.dblclick(b['x']+(g['x']+g['width']/2)*s,b['y']+(g['y']+80)*s);d=p.get_by_role('dialog',name='编辑图表',exact=True);d.get_by_label('第 1 个分类系列 1 数值',exact=True).fill('145.75');d.get_by_label('第 1 个分类系列 1 数值',exact=True).press('Tab');d.get_by_label('系列 1 名称',exact=True).focus();d.get_by_label('当前系列颜色',exact=True).fill('#C5532F');apply_dialog(d);until(lambda:chart()['series'][0]['values'][0]==145.75 and chart()['series'][0].get('color','').upper()=='#C5532F','双击编辑指定系列数值与配色')
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:chart()['series'][0]['values']==before['series'][0]['values'] and chart()['series'][0].get('color')==before['series'][0].get('color'),'一次撤销系列修改')
    d=open_chart();d.get_by_label('第 1 个分类系列 1 数值',exact=True).fill('');apply_dialog(d);expect(d).to_be_visible();assert chart()['series'][0]['values'][0]==120;d.get_by_role('button',name='取消',exact=True).click();passed('空数值阻止应用，保留正式数据')
    d=open_chart();d.get_by_label('图表类型',exact=True).select_option('line');d.get_by_label('图表标题',exact=True).fill('趋势分析');d.get_by_label('显示网格线',exact=True).uncheck();apply_dialog(d);until(lambda:chart()['options']['kind']=='line' and not chart()['options']['grid'],'切换折线保留分类/系列并修改标题网格线');p.screenshot(path=str(root/'.local/chart-line-editor.png'),full_page=True)
    d=open_chart();d.get_by_label('图表类型',exact=True).select_option('pie');apply_dialog(d);expect(d.get_by_role('alert')).to_contain_text('饼图');assert chart()['options']['kind']=='line';passed('多系列/负数不能静默丢数据切换饼图')
    d.get_by_label('系列 2 名称',exact=True).focus();d.get_by_role('button',name='删除当前系列',exact=True).click();d.get_by_label('第 2 个分类系列 1 数值',exact=True).fill('20');d.get_by_label('第 2 个分类系列 1 数值',exact=True).press('Tab');apply_dialog(d);until(lambda:chart()['options']['kind']=='pie' and len(chart()['series'])==1,'单个非负系列切换真实饼图');p.screenshot(path=str(root/'.local/chart-pie-editor.png'),full_page=True)
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:chart()['options']['kind']=='line' and len(chart()['series'])==2,'饼图结构与数据一次撤销恢复两个系列');assert chart()['series'][1]['id']==series_ids[1] and chart()['series'][0]['values'][1]==-20
    d=open_chart();d.get_by_role('button',name='添加分类',exact=True).click();d.get_by_label('分类 4 名称',exact=True).fill('四月');d.get_by_label('第 4 个分类系列 1 数值',exact=True).fill('95');d.get_by_label('第 4 个分类系列 1 数值',exact=True).press('Tab');d.get_by_role('button',name='添加系列',exact=True).click();d.get_by_label('系列 3 名称',exact=True).fill('计划');apply_dialog(d);until(lambda:len(chart()['categories'])==4 and len(chart()['series'])==3,'新增分类/系列与数据原子保存');p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(chart()['categories'])==3 and len(chart()['series'])==2,'新增结构一次撤销')
    p.get_by_role('button',name='锁定柱状图',exact=True).click();until(lambda:element().get('locked'),'锁定保护图表结构与系列');expect(p.get_by_role('button',name='编辑图表数据与样式',exact=True)).to_be_disabled();p.get_by_role('button',name='解锁柱状图',exact=True).click();until(lambda:not element().get('locked'),'解锁恢复编辑')
    p.locator('.layer-row').first.click();p.keyboard.press('Control+c');p.keyboard.press('Control+v');until(lambda:len(page()['elements'])==2,'复制图表与独立系列 ID');assert not set(s['id'] for s in page()['elements'][0]['chart']['series']).intersection(s['id'] for s in page()['elements'][1]['chart']['series']);p.keyboard.press('Control+a');p.keyboard.press('Control+g');until(lambda:len(page().get('groups',[]))==1,'图表支持持久化组合');p.get_by_role('button',name='撤销',exact=True).click();until(lambda:not page().get('groups'),'撤销图表组合');p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(page()['elements'])==1,'撤销图表副本')
    p.locator('.layer-row').first.click();p.keyboard.press('Delete');until(lambda:not page()['elements'],'删除图表');p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(page()['elements'])==1 and chart()['options']['kind']=='line','撤销删除恢复数据和系列 ID');p.get_by_role('button',name='复制页面',exact=True).click();until(lambda:len(current()['slides'])==2,'整页复制重建图表系列');p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(current()['slides'])==1,'撤销图表页面副本')
    p.reload(wait_until='networkidle');d=open_chart();expect(d.get_by_label('图表类型',exact=True)).to_have_value('line');expect(d.get_by_label('第 2 个分类系列 1 数值',exact=True)).to_have_value('-20');d.get_by_role('button',name='取消',exact=True).click();passed('刷新保留分类、系列和全部选项')
    probe=r'''
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';const [deckId,slideId,objectId]=process.argv.slice(1),client=new Client({name:'chart-probe',version:'0.1.0'});await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));async function tool(name,args){const r=await client.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(c=>c.type==='text').text);}try{const r=await tool('chart_data_get',{deckId,slideId,objectId}),s=r.series[0];const result=await tool('proposal_create',{deckId,title:'Agent 修改销售系列',idempotencyKey:`chart_${crypto.randomUUID()}`,readSet:[r.chartDependency,s.dataDependency],ops:[{type:'setChartSeries',slideId,objectId,seriesId:s.id,values:[210,140,190]}]});const preview=await client.callTool({name:'slide_preview',arguments:{deckId,slideId,proposalId:result.proposalId}});if(preview.isError||!preview.content.some(c=>c.type==='image'))throw new Error('Missing preview');}finally{await client.close();}
'''
    def mcp():
        r=subprocess.run(['node','--env-file=.env','--input-type=module','--eval',probe,deck_id,slide_id,object_id],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr
    p.get_by_role('button',name='Agent 工作区',exact=True).click();p.get_by_label('跟随 Agent',exact=True).click();mcp();expect(p.get_by_text('Agent 草稿预览',exact=True)).to_be_visible();assert chart()['series'][0]['values'][0]==120;passed('MCP 指定系列修改可见草稿，正式稿保持原值');p.screenshot(path=str(root/'.local/chart-agent.png'),full_page=True);p.get_by_role('button',name='应用修改',exact=True).click();until(lambda:chart()['series'][0]['values']==[210,140,190],'批准后只写目标系列');assert chart()['series'][1]['values']==[70,0,35]
    p.get_by_label('跟随 Agent',exact=True).click();mcp();expect(p.get_by_text('Agent 草稿预览',exact=True)).to_be_visible();second=editor_context(browser,viewport={'width':1600,'height':1000});second.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+')');p2=second.new_page();p2.goto('http://localhost:5173',wait_until='networkidle');p2.locator('.layer-row').first.click();p2.get_by_role('button',name='编辑图表数据与样式',exact=True).click();d2=p2.get_by_role('dialog',name='编辑图表',exact=True);d2.get_by_label('第 1 个分类系列 1 数值',exact=True).fill('999');d2.get_by_label('第 1 个分类系列 1 数值',exact=True).press('Tab');d2.get_by_role('button',name='应用图表修改',exact=True).click();until(lambda:chart()['series'][0]['values'][0]==999,'另一会话更新目标系列');p.get_by_role('button',name='应用修改',exact=True).click();expect(p.get_by_text('内容冲突',exact=True)).to_be_visible();assert chart()['series'][0]['values'][0]==999;passed('过期 Agent 系列不覆盖人工数据')
    p.get_by_role('button',name='属性',exact=True).click()
    with p.expect_download() as download:p.get_by_role('button',name='导出 PPTX',exact=True).click()
    dest=root/'.local/chart-browser.pptx';download.value.save_as(str(dest))
    with zipfile.ZipFile(dest) as package:
        assert any(n.startswith('ppt/embeddings/') and n.endswith('.xlsx') for n in package.namelist());chart_parts=[name for name in package.namelist() if re.fullmatch(r'ppt/charts/chart\d+\.xml',name)];assert len(chart_parts)==1;xml=package.read(chart_parts[0]).decode();assert '<c:lineChart>' in xml and '<c:v>999</c:v>' in xml and '成本' in xml
    passed('网页导出原生图表与真实可编辑 XLSX 数据');assert not errors,errors;p.set_viewport_size({'width':1280,'height':800});assert p.evaluate('document.documentElement.scrollWidth<=innerWidth');browser.close()
(root/'.local/charts-check.json').write_text(json.dumps({'checks':checks,'deckId':deck_id},ensure_ascii=False,indent=2)+'\n');print('Chart browser checks complete:',len(checks),flush=True)
