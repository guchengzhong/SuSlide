from browser_session import editor_context
"""Real table cells, paste, structure, formatting, dimensions, safe undo, MCP and native export."""
from pathlib import Path
import json
import subprocess
import time
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from playwright.sync_api import sync_playwright, expect
root=Path(__file__).resolve().parent.parent
env=dict(line.split('=',1) for line in (root/'.env').read_text().splitlines() if '=' in line)
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}));checks=[]
def request(path,body=None,binary=False):
    r=urllib.request.Request('http://127.0.0.1:3001'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+env['MAPPT_EDITOR_TOKEN'],'Content-Type':'application/json'});data=opener.open(r,timeout=15).read();return data if binary else json.loads(data)
for _ in range(30):
    try: request('/health');break
    except Exception:time.sleep(.2)
deck=request('/api/decks',{'title':'原生表格与单元格协作验收'});deck_id=deck['id'];slide_id=deck['slides'][0]['id']
def current():return request('/api/decks/'+deck_id)
def page():return current()['slides'][0]
def table():return next(e for e in page()['elements'] if e['type']=='table')
def cell(row,col):return table()['table']['rows'][row]['cells'][col]
def passed(label):checks.append(label);print('PASS:',label,flush=True)
def until(predicate,label):
    end=time.time()+15
    while time.time()<end:
        if predicate():expect(p.locator('.save-state')).to_contain_text('已保存');passed(label);return
        p.wait_for_timeout(100)
    p.screenshot(path=str(root/'.local/tables-failure.png'),full_page=True);print('Pending:',p.evaluate('localStorage.getItem("mappt.pending.v1.local-editor")'),flush=True);raise AssertionError(label)
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'));browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch()
    context=editor_context(browser,viewport={'width':1600,'height':1000});context.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+')');p=context.new_page();errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.goto('http://localhost:5173',wait_until='networkidle')
    p.get_by_role('tab',name='插入',exact=True).click();p.get_by_role('button',name='表格',exact=True).click();d=p.get_by_role('dialog',name='插入表格',exact=True);revision=current()['revision'];d.get_by_label('第 1 行第 1 列',exact=True).fill('取消的内容');d.get_by_role('button',name='取消',exact=True).click();assert current()['revision']==revision and not page()['elements'];passed('插入表格可预览和取消，不改正式稿')
    p.get_by_role('button',name='表格',exact=True).click();d=p.get_by_role('dialog',name='插入表格',exact=True);d.get_by_role('button',name='粘贴数据',exact=True).click();d.get_by_label('粘贴表格数据',exact=True).fill('项目\t数量\t备注\n教学案例\t001\t"含有\n换行"\n图文介绍\t20\t原生可编辑');d.get_by_role('button',name='更新表格数据',exact=True).click();expect(d.get_by_label('表格行数',exact=True)).to_have_value('3');expect(d.get_by_label('表格列数',exact=True)).to_have_value('3');d.get_by_role('button',name='插入表格',exact=True).click();until(lambda:any(e['type']=='table' for e in page()['elements']),'从 Excel TSV 创建原生表格')
    assert cell(1,1)['text']=='001' and cell(1,2)['text']=='含有\n换行';passed('粘贴保留前导零、单元格内换行和全部数据');table_id=table()['id'];original_ids=[[c['id'] for c in r['cells']] for r in table()['table']['rows']]
    p.locator('.layer-row').filter(has_text='表格').first.click();expect(p.get_by_role('tab',name='表格工具',exact=True)).to_have_attribute('aria-selected','true');expect(p.get_by_label('旋转角度',exact=True)).to_be_disabled();passed('表格有专属工具区，保持原生表格的旋转约束')
    def open_table():
        p.locator('.layer-row').filter(has_text='表格').first.click();p.get_by_role('button',name='编辑表格数据与样式',exact=True).click();return p.get_by_role('dialog',name='编辑表格',exact=True)
    def apply_dialog(d):d.get_by_role('button',name='应用表格修改',exact=True).click();expect(d).not_to_be_visible()
    before=table();d=open_table();d.get_by_label('第 2 行第 2 列',exact=True).fill('不保存');d.press('Escape');assert table()==before;passed('表格编辑 Escape 放弃候选修改')
    g=table()['geometry'];b=p.locator('.slide-paper').bounding_box();s=b['width']/1280;p.mouse.dblclick(b['x']+(g['x']+g['width']/2)*s,b['y']+(g['y']+g['height']/2)*s);d=p.get_by_role('dialog',name='编辑表格',exact=True);expect(d.locator('.table-settings .section-title')).to_contain_text('B2');d.get_by_label('第 2 行第 2 列',exact=True).fill('008');d.get_by_role('button',name='单元格粗体',exact=True).click();d.get_by_label('单元格文字颜色',exact=True).fill('#c5532f');d.get_by_label('单元格填充颜色',exact=True).fill('#fff0cc');d.get_by_label('单元格水平对齐',exact=True).select_option('center');d.get_by_label('单元格垂直对齐',exact=True).select_option('bottom');apply_dialog(d);until(lambda:cell(1,1)['text']=='008' and cell(1,1).get('style',{}).get('bold'),'双击定位单元格并保存文字/基础样式')
    assert cell(1,1)['id']==original_ids[1][1] and cell(1,1)['style']['align']=='center' and cell(1,1)['style']['valign']=='bottom'
    def pixel(x,y,color):
        p.wait_for_function('''({x,y,color})=>{const c=document.querySelector('.slide-paper canvas'),s=c.width/1280,v=c.getContext('2d').getImageData(Math.round(x*s),Math.round(y*s),1,1).data;return color.every((n,i)=>Math.abs(v[i]-n)<=3)}''',arg={'x':x,'y':y,'color':color})
    pixel(g['x']+g['width']/2,g['y']+g['height']/3+10,[255,240,204]);passed('表格实际画布呈现单元格填充像素')
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:cell(1,1)['text']=='001' and not cell(1,1).get('style'),'一次撤销恢复单元格文字与样式');p.get_by_role('button',name='重做',exact=True).click();until(lambda:cell(1,1)['text']=='008','重做恢复单元格修改')
    d=open_table();d.get_by_label('第 2 行第 1 列',exact=True).focus();d.get_by_role('button',name='插入行',exact=True).click();d.get_by_role('button',name='插入列',exact=True).click();d.get_by_label('第 3 行第 2 列',exact=True).fill('新增格');apply_dialog(d);until(lambda:len(table()['table']['rows'])==4 and len(table()['table']['columns'])==4,'增添行列与填写新格原子保存')
    assert cell(1,0)['id']==original_ids[1][0] and cell(2,1)['text']=='新增格'
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(table()['table']['rows'])==3 and len(table()['table']['columns'])==3,'一次撤销新增行列与新格内容');assert [[c['id'] for c in r['cells']] for r in table()['table']['rows']]==original_ids
    d=open_table();d.get_by_label('第 3 行第 3 列',exact=True).focus();d.get_by_role('button',name='删除行',exact=True).click();d.get_by_role('button',name='删除列',exact=True).click();apply_dialog(d);until(lambda:len(table()['table']['rows'])==2 and len(table()['table']['columns'])==2,'删除行列保留其他稳定格子')
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(table()['table']['rows'])==3 and len(table()['table']['columns'])==3,'撤销删除完整恢复行列及内容');assert cell(2,2)['text']=='原生可编辑'
    d=open_table();d.get_by_label('第 2 行第 1 列',exact=True).focus();d.get_by_label('当前列宽',exact=True).fill('280');d.get_by_label('当前列宽',exact=True).press('Tab');d.get_by_label('当前行高',exact=True).fill('90');d.get_by_label('当前行高',exact=True).press('Tab');apply_dialog(d);until(lambda:abs(table()['geometry']['width']-920)<.01 and abs(table()['geometry']['height']-210)<.01,'像素列宽与行高调整同时更新表格几何')
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:table()['geometry']==g,'撤销尺寸恢复原始行列分配与外框')
    d=open_table();d.get_by_label('表头填充颜色',exact=True).fill('#234c3b');d.get_by_label('表头文字颜色',exact=True).fill('#ffffff');d.get_by_label('交替行底色',exact=True).uncheck();d.get_by_label('表格边框宽度',exact=True).fill('2');d.get_by_label('表格边框宽度',exact=True).press('Tab');apply_dialog(d);until(lambda:table()['table']['options']['headerFill'].upper()=='#234C3B' and table()['table']['options']['borderWidth']==2,'保存表头/交替行与边框样式')
    pixel(g['x']+10,g['y']+10,[35,76,59]);p.get_by_role('button',name='撤销',exact=True).click();until(lambda:table()['table']['options']['headerFill']=='#536FE7','撤销表格样式')
    d=open_table();d.get_by_label('表格默认字号',exact=True).fill('16');d.get_by_label('表格默认字号',exact=True).press('Tab');apply_dialog(d);until(lambda:table()['style']['fontSizePt']==16,'对话框可修改整表默认字号');p.get_by_role('button',name='撤销',exact=True).click();until(lambda:table()['style']['fontSizePt']==18,'默认字号一次撤销')
    d=open_table();d.get_by_label('表头填充颜色',exact=True).fill('#234c3b');d.get_by_role('button',name='恢复表格主题颜色',exact=True).click();apply_dialog(d);assert table()['table']['options']['headerFill']=='#536FE7';passed('候选手工配色可恢复表格主题颜色')
    def point(x,y):
        b=p.locator('.slide-paper').bounding_box();return b['x']+x*b['width']/1280,b['y']+y*b['width']/1280
    before=table()['geometry'];revision=current()['revision'];p.keyboard.down('Alt');p.mouse.move(*point(before['x']+100,before['y']+30));p.mouse.down();p.mouse.move(*point(before['x']+145,before['y']+55),steps=10);p.mouse.up();p.keyboard.up('Alt');until(lambda:abs(table()['geometry']['x']-before['x']-45)<2,'拖动含多行单元格的表格');assert table()['geometry']['height']==before['height'] and current()['revision']==revision+1;passed('拖动不把自动增高写回最小行高')
    d=open_table();expect(d.get_by_label('表格高度',exact=True)).to_have_value(str(before['height']));d.get_by_role('button',name='取消',exact=True).click();passed('双击编辑仍读取存储的最小高度')
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:table()['geometry']==before,'拖动一次撤销恢复原几何')
    p.get_by_role('button',name='锁定表格',exact=True).click();until(lambda:table().get('locked'),'锁定保护表格数据与结构');expect(p.get_by_role('button',name='编辑表格数据与样式',exact=True)).to_be_disabled();p.get_by_role('button',name='解锁表格',exact=True).click();until(lambda:not table().get('locked'),'解锁恢复表格编辑')
    p.locator('.layer-row').filter(has_text='表格').first.click();p.keyboard.press('Control+c');p.keyboard.press('Control+v');until(lambda:len([e for e in page()['elements'] if e['type']=='table'])==2,'复制表格重建独立的行列与单元格 ID');copies=[e for e in page()['elements'] if e['type']=='table'];assert not set(c['id'] for r in copies[0]['table']['rows'] for c in r['cells']).intersection(c['id'] for r in copies[1]['table']['rows'] for c in r['cells'])
    assert copies[0]['geometry']['height']==copies[1]['geometry']['height'];passed('复制含自动增高的表格保留最小高度')
    p.keyboard.press('Control+a');p.keyboard.press('Control+g');until(lambda:len(page().get('groups',[]))==1,'原生表格支持持久化组合');before_group=[e['geometry'] for e in page()['elements']];p.keyboard.press('ArrowRight');until(lambda:all(abs(e['geometry']['x']-b['x']-1)<.01 for e,b in zip(page()['elements'],before_group)),'方向键移动表格整组且保留自动行高');assert all(e['geometry']['height']==b['height'] for e,b in zip(page()['elements'],before_group))
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:[e['geometry'] for e in page()['elements']]==before_group,'表格组合移动一次撤销');p.get_by_role('button',name='撤销',exact=True).click();until(lambda:not page().get('groups'),'撤销表格组合')
    p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(page()['elements'])==1,'一次撤销表格副本')
    p.locator('.layer-row').filter(has_text='表格').first.click();p.keyboard.press('Delete');until(lambda:not page()['elements'],'删除表格及所有子对象');p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(page()['elements'])==1 and cell(1,1)['text']=='008','撤销删除恢复数据、样式与 ID')
    p.get_by_role('button',name='复制页面',exact=True).click();until(lambda:len(current()['slides'])==2,'复制页面保留原生表格并重建子 ID');p.get_by_role('button',name='撤销',exact=True).click();until(lambda:len(current()['slides'])==1,'撤销表格页面副本')
    p.reload(wait_until='networkidle');p.locator('.layer-row').filter(has_text='表格').first.click();d=open_table();expect(d.get_by_label('第 2 行第 2 列',exact=True)).to_have_value('008');d.get_by_role('button',name='取消',exact=True).click();passed('刷新保留表格内容和单元格样式')
    probe=r'''
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const [deckId,slideId,objectId]=process.argv.slice(1),client=new Client({name:'table-probe',version:'0.1.0'});await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.MAPPT_AGENT_TOKEN}`}}}));async function tool(name,args){const r=await client.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(c=>c.type==='text').text);}
try{const r=await tool('table_cells_get',{deckId,slideId,objectId,rowOffset:1,rowLimit:1,columnOffset:1,columnLimit:1});if(r.cells.length!==1)throw new Error('Missing selected cell');const c=r.cells[0];const p=await tool('proposal_create',{deckId,title:'Agent 修改 B2 单元格',idempotencyKey:`cell_${crypto.randomUUID()}`,readSet:[c.textDependency],ops:[{type:'setTableCell',slideId,objectId,cellId:c.id,text:'Agent 42'}]});const v=await client.callTool({name:'slide_preview',arguments:{deckId,slideId,proposalId:p.proposalId}});if(v.isError||!v.content.some(c=>c.type==='image'))throw new Error('Preview missing');}finally{await client.close();}
'''
    def mcp():
        r=subprocess.run(['node','--env-file=.env','--input-type=module','--eval',probe,deck_id,slide_id,table_id],cwd=root,capture_output=True,text=True,timeout=30);assert r.returncode==0,r.stderr
    p.get_by_role('button',name='Agent 工作区',exact=True).click();p.get_by_label('跟随 Agent',exact=True).click();mcp();expect(p.get_by_text('Agent 草稿预览',exact=True)).to_be_visible();assert cell(1,1)['text']=='008';p.screenshot(path=str(root/'.local/table-agent.png'),full_page=True);passed('MCP 修改指定格子进入可见草稿，正式数据未改变')
    p.get_by_role('button',name='应用修改',exact=True).click();until(lambda:cell(1,1)['text']=='Agent 42','前端批准后只应用指定单元格')
    p.get_by_label('跟随 Agent',exact=True).click();mcp();expect(p.get_by_text('Agent 草稿预览',exact=True)).to_be_visible()
    second=editor_context(browser,viewport={'width':1600,'height':1000});second.add_init_script('localStorage.setItem("mappt.deck.local-editor",'+json.dumps(deck_id)+')');p2=second.new_page();p2.goto('http://localhost:5173',wait_until='networkidle');p2.locator('.layer-row').filter(has_text='表格').first.click();p2.get_by_role('button',name='编辑表格数据与样式',exact=True).click();d2=p2.get_by_role('dialog',name='编辑表格',exact=True);d2.get_by_label('第 2 行第 2 列',exact=True).fill('人工最新值');d2.get_by_role('button',name='应用表格修改',exact=True).click();until(lambda:cell(1,1)['text']=='人工最新值','另一会话更新同一格子')
    p.get_by_role('button',name='应用修改',exact=True).click();expect(p.get_by_text('内容冲突',exact=True)).to_be_visible();assert cell(1,1)['text']=='人工最新值';passed('过期 Agent 单元格不覆盖人工新值')
    p.get_by_role('button',name='属性',exact=True).click()
    with p.expect_download() as download:p.get_by_role('button',name='导出 PPTX',exact=True).click()
    dest=root/'.local/table-browser.pptx';download.value.save_as(str(dest))
    with zipfile.ZipFile(dest) as package:
        ns={'p':'http://schemas.openxmlformats.org/presentationml/2006/main','a':'http://schemas.openxmlformats.org/drawingml/2006/main'};xml=ET.fromstring(package.read('ppt/slides/slide1.xml'));assert xml.find('.//a:tbl',ns) is not None and len(xml.findall('.//a:tr',ns))==3;assert '人工最新值' in ''.join(n.text or '' for n in xml.findall('.//a:t',ns))
    passed('网页导出为真实可编辑 a:tbl，保留数据与样式');p.screenshot(path=str(root/'.local/table-editor.png'),full_page=True);p.set_viewport_size({'width':1280,'height':800});assert p.evaluate('document.documentElement.scrollWidth<=innerWidth');assert not errors,errors;browser.close()
(root/'.local/tables-check.json').write_text(json.dumps({'checks':checks,'deckId':deck_id},ensure_ascii=False,indent=2)+'\n');print('Table browser checks complete:',len(checks),flush=True)
