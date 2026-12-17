from browser_session import editor_context, enable_draft_follow
"""Real browser drawing, endpoint gestures, relationship copying, MCP review and native PPTX."""
from pathlib import Path
import json
import subprocess
import time
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parent.parent
env = dict(line.split('=', 1) for line in (root / '.env').read_text().splitlines() if '=' in line)
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
checks = []
def request(path, body=None):
    req = urllib.request.Request('http://127.0.0.1:3001' + path, data=json.dumps(body).encode() if body is not None else None, headers={'Authorization': 'Bearer ' + env['SUSLIDE_EDITOR_TOKEN'], 'Content-Type': 'application/json'})
    return json.loads(opener.open(req, timeout=15).read())
deck = request('/api/decks', {'title': '图形与连接线验收'}); deck_id, slide_id = deck['id'], deck['slides'][0]['id']
def current(): return request('/api/decks/' + deck_id)
def first(): return current()['slides'][0]
def obj(name): return next(e for e in first()['elements'] if e['name'] == name)
def passed(label): checks.append(label); print('PASS:', label, flush=True)
def until(predicate, label):
    end = time.time() + 15
    while time.time() < end:
        if predicate(): expect(p.locator('.save-state')).to_contain_text('已保存'); passed(label); return
        time.sleep(.1)
    p.screenshot(path=str(root / '.local/connectors-failure.png'), full_page=True); raise AssertionError(label)

with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    context = editor_context(browser,viewport={'width': 1600, 'height': 1000})
    context.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p = context.new_page(); errors = []; p.on('pageerror', lambda error: errors.append(str(error)))
    p.goto('http://localhost:5173', wait_until='networkidle')
    def field(name, value):
        p.get_by_label(name, exact=True).fill(str(value)); p.get_by_label(name, exact=True).press('Tab')
    for name, kind, x, y, w, h in [('圆角矩形', 'roundRect', 100, 150, 200, 100), ('三角形', 'triangle', 600, 150, 200, 100), ('椭圆', 'ellipse', 900, 400, 180, 100)]:
        p.get_by_role('tab', name='插入', exact=True).click(); p.get_by_role('button', name=name, exact=True).click()
        until(lambda: any(e['type'] == kind for e in first()['elements']), '插入' + name)
        for key, value in [('x', x), ('y', y), ('width', w), ('height', h)]:
            field('对象' + key, value); until(lambda: obj(name)['geometry'][key] == value, name + key)
    a_id, b_id, ellipse_id = obj('圆角矩形')['id'], obj('三角形')['id'], obj('椭圆')['id']
    p.get_by_role('button', name='圆角矩形', exact=True).last.click(); p.get_by_role('button', name='三角形', exact=True).last.click(modifiers=['Shift'])
    p.get_by_role('button', name='连接所选对象', exact=True).click()
    until(lambda: any(e['type'] == 'line' for e in first()['elements']), '从两个所选图形创建正式连接箭头')
    line_id = obj('连接箭头')['id']
    assert obj('连接箭头')['connector'] == {'start': {'objectId': a_id, 'anchor': 'right'}, 'end': {'objectId': b_id, 'anchor': 'left'}, 'endArrow': True}
    expect(p.get_by_label('对象x', exact=True)).to_be_disabled()
    passed('连接线属性显示实际目标，附着几何由端点计算')
    def choose(name): p.locator('.layer-row').filter(has_text=name).first.click()
    def screen(x, y):
        box = p.locator('.slide-paper').bounding_box(); scale = box['width'] / 1280
        return box['x'] + x * scale, box['y'] + y * scale
    def stroke_at(x, y):
        box = p.locator('.slide-paper').bounding_box(); scale = box['width'] / 1280
        p.wait_for_function('''({x,y})=>{const c=document.querySelector('.slide-paper canvas'),ctx=c.getContext('2d');for(let a=-2;a<=2;a++)for(let b=-2;b<=2;b++){const v=ctx.getImageData(x+a,y+b,1,1).data;if(Math.abs(v[0]-83)<8&&Math.abs(v[1]-111)<8&&Math.abs(v[2]-231)<8)return true;}return false;}''', arg={'x': round(x * scale), 'y': round(y * scale)})
    # Anchor geometry (300,200) -> (650,200). Drag start target down while mouse is held.
    choose('圆角矩形'); revision = current()['revision']; x, y = screen(200, 200)
    p.mouse.move(x, y); p.mouse.down(); p.keyboard.down('Alt'); nx, ny = screen(200, 400); p.mouse.move(nx, ny, steps=12)
    stroke_at(475, 300); assert current()['revision'] == revision
    passed('鼠标未松开时，真实连线像素已跟随图形且未提前保存')
    p.mouse.up(); p.keyboard.up('Alt'); until(lambda: abs(obj('圆角矩形')['geometry']['y'] - 350) < 3, '松开鼠标一次保存图形移动')
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: obj('圆角矩形')['geometry']['y'] == 150, '撤销移动后连接线恢复')
    choose('连接箭头')
    p.get_by_label('起点连接点', exact=True).select_option('bottom'); until(lambda: obj('连接箭头')['connector']['start']['anchor'] == 'bottom', '属性切换图形连接边')
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: obj('连接箭头')['connector']['start']['anchor'] == 'right', '撤销连接点修改')
    choose('连接箭头'); x, y = screen(300, 200); nx, ny = screen(450, 500)
    p.mouse.move(x, y); p.mouse.down(); p.mouse.move(nx, ny, steps=12); p.mouse.up()
    until(lambda: 'objectId' not in obj('连接箭头')['connector']['start'], '拖动端点离开对象，保存自由端点')
    start = obj('连接箭头')['connector']['start']; assert abs(start['x'] - 450) < 3 and abs(start['y'] - 500) < 3, start
    x, y = screen(start['x'], start['y']); nx, ny = screen(900, 450)
    p.mouse.move(x, y); p.mouse.down(); p.mouse.move(nx, ny, steps=12); p.mouse.up()
    until(lambda: obj('连接箭头')['connector']['start'].get('objectId') == ellipse_id, '拖动端点吸附椭圆左边缘')
    assert obj('连接箭头')['connector']['start']['anchor'] == 'left'
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: 'objectId' not in obj('连接箭头')['connector']['start'], '撤销吸附恢复自由端点')
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: obj('连接箭头')['connector']['start'].get('objectId') == a_id, '连续撤销恢复原连接关系')
    # Escape during endpoint drag leaves persisted data intact.
    choose('连接箭头'); before = obj('连接箭头'); revision = current()['revision']; x, y = screen(300, 200); nx, ny = screen(420, 470)
    p.mouse.move(x, y); p.mouse.down(); p.mouse.move(nx, ny, steps=8); p.keyboard.press('Escape'); p.mouse.up()
    assert obj('连接箭头') == before and current()['revision'] == revision
    passed('Escape 放弃尚未提交的端点拖动')
    # Free arrows are truly editable and rotate by changing their endpoints.
    p.get_by_role('tab', name='插入', exact=True).click(); p.get_by_role('button', name='箭头', exact=True).click(); until(lambda: any(e['name'] == '箭头' for e in first()['elements']), '插入自由箭头')
    choose('箭头'); free_start = obj('箭头')['connector']['start']; x, y = screen(free_start['x'], free_start['y']); nx, ny = screen(220, 500)
    p.mouse.move(x, y); p.mouse.down(); p.mouse.move(nx, ny, steps=10); p.mouse.up()
    until(lambda: abs(obj('箭头')['connector']['start'].get('y', 0) - 500) < 3, '自由箭头也可直接拖动端点')
    field('起点x', 250); until(lambda: obj('箭头')['connector']['start']['x'] == 250, '自由箭头起点坐标编辑')
    p.get_by_label('终点箭头', exact=True).select_option('false'); until(lambda: not obj('箭头')['connector']['endArrow'], '切换为普通直线')
    choose('箭头'); p.keyboard.press('Delete'); until(lambda: not any(e['name'] == '箭头' for e in first()['elements']), '删除自由线条')
    # Group transforms preserve attached ends and transform free endpoints exactly once.
    choose('连接箭头'); p.get_by_label('终点目标', exact=True).select_option('')
    until(lambda: 'objectId' not in obj('连接箭头')['connector']['end'], '断开终点保留世界坐标')
    choose('圆角矩形'); p.locator('.layer-row').filter(has_text='连接箭头').first.click(modifiers=['Shift']); p.keyboard.press('Control+g')
    until(lambda: len(first().get('groups', [])) == 1, '连接线与图形组成可持久化组合')
    before_c = obj('连接箭头')['connector']; p.locator('.group-row').click(); revision = current()['revision']
    p.keyboard.down('Alt'); p.mouse.move(*screen(200, 200)); p.mouse.down(); p.mouse.move(*screen(250, 230), steps=12); p.mouse.up(); p.keyboard.up('Alt')
    until(lambda: abs(obj('圆角矩形')['geometry']['x'] - 150) < 3, '拖动连接组合只平移一次')
    assert abs(obj('连接箭头')['connector']['end']['x'] - 700) < 3 and abs(obj('连接箭头')['connector']['end']['y'] - 230) < 3
    assert obj('连接箭头')['connector']['start'] == before_c['start'] and current()['revision'] == revision + 1
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: obj('圆角矩形')['geometry']['x'] == 100 and obj('连接箭头')['connector'] == before_c, '一次撤销组合移动和自由端点')
    p.locator('.group-row').click(); scale = p.locator('.slide-paper').bounding_box()['width'] / 1280
    p.mouse.move(*screen(300 + 2 / scale, 250 + 2 / scale)); p.mouse.down(); p.mouse.move(*screen(400 + 2 / scale, 300 + 2 / scale), steps=12); p.mouse.up()
    until(lambda: obj('圆角矩形')['geometry']['width'] > 280, '组合缩放时连接线随目标变换')
    g = obj('圆角矩形')['geometry']; end = obj('连接箭头')['connector']['end']; factor = g['width'] / 200
    assert abs(end['x'] - (g['x'] + 550 * factor)) < 3 and abs(end['y'] - (g['y'] + 50 * factor)) < 3, (g, end)
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: obj('圆角矩形')['geometry']['width'] == 200 and obj('连接箭头')['connector'] == before_c, '一次撤销连接组合缩放')
    p.locator('.group-row').click(); p.keyboard.press('Control+Shift+g'); until(lambda: not first().get('groups'), '连接组合可解组')
    choose('连接箭头'); p.get_by_label('终点目标', exact=True).select_option(b_id); until(lambda: obj('连接箭头')['connector']['end'].get('objectId') == b_id, '重新连接原目标')
    # Copy a full connected selection, then copy a lone connector.
    choose('圆角矩形'); p.locator('.layer-row').filter(has_text='三角形').first.click(modifiers=['Shift']); p.locator('.layer-row').filter(has_text='连接箭头').first.click(modifiers=['Shift'])
    p.keyboard.press('Control+c'); p.keyboard.press('Control+v'); until(lambda: len(first()['elements']) == 7, '复制图形与连接线')
    copied = [e for e in first()['elements'] if e['name'].endswith(' 副本')]; c = next(e for e in copied if e['type'] == 'line'); new_ids = {e['id'] for e in copied}
    assert c['connector']['start']['objectId'] in new_ids and c['connector']['end']['objectId'] in new_ids
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: len(first()['elements']) == 4, '一次撤销整个连接副本')
    choose('连接箭头'); p.keyboard.press('Control+c'); p.keyboard.press('Control+v'); until(lambda: len(first()['elements']) == 5, '单独复制连接线')
    lone = next(e for e in first()['elements'] if e['name'] == '连接箭头 副本'); assert 'objectId' not in lone['connector']['start'] and 'objectId' not in lone['connector']['end']
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: len(first()['elements']) == 4, '撤销单线副本')
    choose('圆角矩形'); before_line = obj('连接箭头')['connector']; p.keyboard.press('Delete'); until(lambda: not any(e['id'] == a_id for e in first()['elements']), '删除连接目标，保留线条在原位置')
    assert obj('连接箭头')['connector']['start'] == {'x': 300, 'y': 200}
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: obj('连接箭头')['connector'] == before_line and any(e['id'] == a_id for e in first()['elements']), '一次撤销恢复图形及连接关系')
    p.get_by_role('button', name='复制页面', exact=True).click(); until(lambda: len(current()['slides']) == 2, '复制页面保留连接')
    copied = current()['slides'][1]; copied_ids = {e['id'] for e in copied['elements']}; c = next(e for e in copied['elements'] if e['type'] == 'line')['connector']; assert c['start']['objectId'] in copied_ids and c['end']['objectId'] in copied_ids
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: len(current()['slides']) == 1, '撤销连接页面副本')
    # Real MCP client produces a draft; front-end approval remains required.
    probe = r'''
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const [deckId,slideId,objectId]=process.argv.slice(1);const client=new Client({name:'connector-probe',version:'0.1.0'});
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));
async function tool(name,args){const r=await client.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(c=>c.type==='text').text);}
try{const r=await tool('object_get',{deckId,slideId,objectId});if(!r.connectorDependencies?.length||r.object.geometry.width<100)throw new Error('Missing connector geometry/dependencies');const c={...r.object.connector,endArrow:false};const p=await tool('proposal_create',{deckId,title:'Agent 修改连接线箭头',idempotencyKey:`connector_${crypto.randomUUID()}`,readSet:r.connectorDependencies,ops:[{type:'setConnector',slideId,objectId,connector:c}]});const preview=await client.callTool({name:'slide_preview',arguments:{deckId,slideId,proposalId:p.proposalId}});if(preview.isError||!preview.content.some(c=>c.type==='image'))throw new Error('Missing preview');console.log(JSON.stringify(p));}finally{await client.close();}
'''
    def mcp():
        r = subprocess.run(['node', '--env-file=.env', '--input-type=module', '--eval', probe, deck_id, slide_id, line_id], cwd=root, capture_output=True, text=True, timeout=30)
        assert r.returncode == 0, r.stderr
    p.get_by_role('button', name='Agent 工作区', exact=True).click(); enable_draft_follow(p); mcp()
    expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible(); assert obj('连接箭头')['connector']['endArrow']
    p.screenshot(path=str(root / '.local/connectors-agent.png'), full_page=True)
    p.get_by_role('button', name='应用修改', exact=True).click(); until(lambda: not obj('连接箭头')['connector']['endArrow'], 'MCP 连线提案实时预览，经前端批准保存')
    # A target moved after reading invalidates the proposal, even when connector's own version is unchanged.
    enable_draft_follow(p); mcp(); expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible()
    second = editor_context(browser,viewport={'width': 1440, 'height': 1000}); second.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p2 = second.new_page(); p2.goto('http://localhost:5173', wait_until='networkidle'); p2.locator('.layer-row').filter(has_text='三角形').first.click(); p2.get_by_label('对象x', exact=True).fill('650'); p2.get_by_label('对象x', exact=True).press('Tab')
    until(lambda: obj('三角形')['geometry']['x'] == 650, '另一会话移动连接目标')
    p.get_by_role('button', name='应用修改', exact=True).click(); expect(p.get_by_text('内容冲突', exact=True)).to_be_visible(); assert obj('三角形')['geometry']['x'] == 650
    passed('目标几何变化后旧 Agent 端点提案被拒绝')
    p.get_by_role('button', name='返回正式稿', exact=True).click()
    p.get_by_role('button', name='属性', exact=True).click(); choose('连接箭头'); p.get_by_role('button', name='锁定连接箭头', exact=True).click(); until(lambda: obj('连接箭头').get('locked'), '锁定连接线')
    expect(p.get_by_label('起点目标', exact=True)).to_be_disabled()
    p.get_by_role('button', name='解锁连接箭头', exact=True).click(); until(lambda: not obj('连接箭头').get('locked'), '解锁恢复端点编辑')
    p.reload(wait_until='networkidle'); choose('连接箭头'); expect(p.get_by_label('起点目标', exact=True)).to_have_value(a_id)
    passed('刷新后保留图形连接关系')
    with p.expect_download() as download: p.get_by_role('button', name='导出 PPTX', exact=True).click()
    destination = root / '.local/connectors-browser.pptx'; download.value.save_as(str(destination))
    with zipfile.ZipFile(destination) as package:
        ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main', 'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}
        xml = ET.fromstring(package.read('ppt/slides/slide1.xml')); c = xml.find('.//p:cxnSp', ns); assert c is not None
        assert c.find('p:nvCxnSpPr/p:cNvCxnSpPr/a:stCxn', ns) is not None and c.find('p:nvCxnSpPr/p:cNvCxnSpPr/a:endCxn', ns) is not None
    passed('网页导出包含原生连接形状及两端 glue 关系')
    p.screenshot(path=str(root / '.local/connectors-editor.png'), full_page=True)
    assert not errors, errors
    browser.close()
(root / '.local/connectors-check.json').write_text(json.dumps({'checks': checks, 'deckId': deck_id}, ensure_ascii=False, indent=2) + '\n')
print('Connector browser checks complete:', len(checks), flush=True)
