from browser_session import editor_context
"""Persistent grouping, real MCP review and native PPTX groups on an isolated deck."""
from pathlib import Path
import json
import subprocess
import time
import urllib.request
import uuid
import zipfile
import xml.etree.ElementTree as ET
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parent.parent
env = dict(line.split('=', 1) for line in (root / '.env').read_text().splitlines() if '=' in line)
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
checks = []
def request(path, body=None):
    req = urllib.request.Request('http://127.0.0.1:3001' + path, data=json.dumps(body).encode() if body is not None else None,
        headers={'Authorization': 'Bearer ' + env['SUSLIDE_EDITOR_TOKEN'], 'Content-Type': 'application/json'})
    return json.loads(opener.open(req, timeout=15).read())
deck = request('/api/decks', {'title': '持久化组合验收'})
deck_id, slide_id = deck['id'], deck['slides'][0]['id']
ids = ['group_check_' + uuid.uuid4().hex[:10] for _ in range(4)]
objects = []
for i, (name, kind, x, y, w, h) in enumerate([('组内标题', 'text', 130, 170, 340, 90), ('独立对象', 'ellipse', 900, 400, 160, 100), ('组内色块', 'rect', 120, 300, 380, 180), ('另一个对象', 'rect', 650, 160, 160, 100)]):
    objects.append({'id': ids[i], 'type': kind, 'name': name, 'text': '可以组合的原生文字' if kind == 'text' else '',
        'geometry': {'x': x, 'y': y, 'width': w, 'height': h, 'rotation': 0},
        'style': {'fill': '#F9E2D5', 'stroke': '#C5532F', 'strokeWidth': 0, 'color': '#17213B', 'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 30, 'bold': True, 'align': 'left', 'opacity': 1}})
request('/api/decks/' + deck_id + '/operations', {'idempotencyKey': 'seed_groups', 'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': 1}],
    'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': value} for value in objects]})
def current(): return request('/api/decks/' + deck_id)
def first(): return current()['slides'][0]
def groups(): return first().get('groups', [])
def positions(): return {item['id']: item['geometry'] for item in first()['elements']}
def passed(label):
    checks.append(label); print('PASS:', label, flush=True)
def until(predicate, label):
    end = time.time() + 15
    while time.time() < end:
        if predicate():
            expect(p.locator('.save-state')).to_contain_text('已保存')
            passed(label); return
        time.sleep(.1)
    p.screenshot(path=str(root / '.local/groups-failure.png'), full_page=True)
    raise AssertionError(label)

with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    context = editor_context(browser,viewport={'width': 1440, 'height': 1000})
    context.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p = context.new_page(); errors = []
    p.on('pageerror', lambda error: errors.append(str(error)))
    p.goto('http://localhost:5173', wait_until='networkidle')
    p.get_by_role('button', name='组内标题', exact=True).click()
    p.get_by_role('button', name='组内色块', exact=True).click(modifiers=['Shift'])
    before = positions(); revision = current()['revision']
    p.keyboard.press('Control+g')
    until(lambda: len(groups()) == 1, 'Ctrl+G 创建持久化组合')
    original_group = groups()[0]['id']
    assert positions() == before and current()['revision'] == revision + 1
    assert [e['id'] for e in first()['elements']] == [ids[1], ids[0], ids[2], ids[3]]
    expect(p.locator('.property-panel .section-title').first).to_contain_text('组合 1')
    expect(p.locator('.group-members .layer-row')).to_have_count(2)
    passed('非连续对象组合后保留内容/ID/坐标，图层连续且可查看成员')
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: len(groups()) == 0 and [e['id'] for e in first()['elements']] == ids, '撤销组合恢复原始图层')
    p.get_by_role('button', name='重做', exact=True).click()
    until(lambda: len(groups()) == 1, '重做恢复组合')
    p.reload(wait_until='networkidle')
    p.get_by_role('button', name='组内标题', exact=True).click()
    expect(p.locator('.property-panel .section-title').first).to_contain_text('组合 1')
    passed('刷新后点击任一成员仍选中整组')

    def point(x, y):
        box = p.locator('.slide-paper').bounding_box()
        return box['x'] + x * box['width'] / 1280, box['y'] + y * box['width'] / 1280
    before = positions(); revision = current()['revision']
    p.keyboard.down('Alt'); p.mouse.move(*point(220, 370)); p.mouse.down(); p.mouse.move(*point(270, 400), steps=12); p.mouse.up(); p.keyboard.up('Alt')
    until(lambda: all(abs(positions()[id]['x'] - before[id]['x'] - 50) < 2 for id in [ids[0], ids[2]]), '拖动组合成员带动整组')
    assert positions()[ids[1]] == before[ids[1]] and current()['revision'] == revision + 1
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: positions() == before, '组合拖动一次撤销，成员关系保持')
    p.get_by_role('tab', name='排列', exact=True).click()
    p.get_by_role('button', name='页面左对齐', exact=True).click()
    until(lambda: positions()[ids[2]]['x'] == 0 and positions()[ids[0]]['x'] == 10, '对齐组合只平移整组，不破坏内部排版')
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: positions() == before, '整组对齐一次撤销')
    p.get_by_role('button', name='组内标题', exact=True).dblclick()
    overlay = p.get_by_label('画布文字编辑'); overlay.fill('组合内部也能编辑中文'); overlay.press('Control+Enter')
    until(lambda: next(e for e in first()['elements'] if e['id'] == ids[0])['text'] == '组合内部也能编辑中文', '双击组内文字可直接编辑')
    assert len(groups()) == 1
    p.locator('.group-row').click(); p.keyboard.press('Control+c'); p.keyboard.press('Control+v')
    until(lambda: len(groups()) == 2 and len(first()['elements']) == 6, '复制粘贴保留组合并生成独立组和成员 ID')
    assert len({g['id'] for g in groups()}) == 2
    assert not set(groups()[0]['objectIds']) & set(groups()[1]['objectIds'])
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: len(groups()) == 1 and len(first()['elements']) == 4, '一次撤销移除粘贴的整组')
    p.locator('.group-row').click(); p.keyboard.press('Delete')
    until(lambda: len(groups()) == 0 and len(first()['elements']) == 2, '删除组合同时删除全部成员')
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: len(groups()) == 1 and len(first()['elements']) == 4, '一次撤销恢复组合及成员')
    p.locator('.group-row').click(); p.keyboard.press('Control+Shift+g')
    until(lambda: len(groups()) == 0, 'Ctrl+Shift+G 解组且保留原对象')
    assert len(first()['elements']) == 4
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: len(groups()) == 1, '撤销解组恢复组合')

    with p.expect_download() as download:
        p.get_by_role('button', name='导出 PPTX', exact=True).click()
    destination = root / '.local/groups-verified.pptx'; download.value.save_as(str(destination))
    with zipfile.ZipFile(destination) as package:
        xml = ET.fromstring(package.read('ppt/slides/slide1.xml'))
        ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main', 'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}
        native = xml.findall('.//p:grpSp', ns)
        assert len(native) == 1 and len(native[0].findall('p:sp', ns)) == 2
        assert '组合内部也能编辑中文' in ''.join(e.text or '' for e in native[0].findall('.//a:t', ns))
    passed('浏览器导出原生 PPTX 组合，组内文字和形状仍可编辑')
    p.get_by_role('button', name='复制页面', exact=True).click()
    until(lambda: len(current()['slides']) == 2, '复制页面保留组合结构')
    copied = current()['slides'][1]
    assert len(copied.get('groups', [])) == 1 and copied['groups'][0]['id'] != original_group
    assert not set(copied['groups'][0]['objectIds']) & set(ids)
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: len(current()['slides']) == 1, '一次撤销复制的组合页面')

    # A real MCP proposal creates a second group; the first group remains intact.
    p.get_by_role('button', name='Agent 工作区', exact=True).click(); p.get_by_label('跟随 Agent', exact=True).click()
    probe = r'''
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const deckId=process.argv[1], mode=process.argv[2];
const client=new Client({name:'suslide-group-probe',version:'0.1.0'});
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));
async function tool(name,args){const result=await client.callTool({name,arguments:args});if(result.isError)throw new Error(JSON.stringify(result));return JSON.parse(result.content.find(c=>c.type==='text').text);}
try {
const snapshot=await tool('presentation_inspect',{deckId}), slide=snapshot.slides[0];
let ops,readSet,title;
if(mode==='group'){
 const members=snapshot.objects.filter(o=>!slide.groups.some(g=>g.objectIds.includes(o.objectId)));
 ops=[{type:'groupElements',slideId:slide.id,groupId:`agent_group_${crypto.randomUUID().replaceAll('-','')}`,name:'Agent 组合',objectIds:members.map(o=>o.objectId)}];
 readSet=[slide.groupsDependency,{targetId:slide.id,field:'elements',version:slide.fieldVersions.elements}]; title='Agent 组合两个独立对象';
}else{
 const group=slide.groups.find(g=>g.name==='Agent 组合');const object=await tool('object_get',{deckId,slideId:slide.id,objectId:group.id});
 if(object.members.length!==2)throw new Error('Missing group members');
 readSet=object.dependencies;ops=object.members.map(e=>({type:'setGeometry',slideId:slide.id,objectId:e.id,geometry:{x:e.geometry.x+30}}));title='等待期间会解组的旧提案';
}
console.log(JSON.stringify(await tool('proposal_create',{deckId,title,idempotencyKey:`group_probe_${crypto.randomUUID()}`,readSet,ops})));
}finally{await client.close();}
'''
    def mcp(mode):
        result = subprocess.run(['node', '--env-file=.env', '--input-type=module', '--eval', probe, deck_id, mode], cwd=root, capture_output=True, text=True, timeout=30)
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)
    mcp('group')
    expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible()
    assert len(groups()) == 1
    p.get_by_role('button', name='属性', exact=True).click()
    expect(p.locator('.property-panel .section-title').first).to_contain_text('Agent 组合')
    p.locator('.right-tabs').get_by_role('button', name='Agent').click()
    p.get_by_role('button', name='应用修改', exact=True).click()
    until(lambda: len(groups()) == 2, 'MCP 分组提案实时预览并经前端批准持久化')
    p.get_by_label('跟随 Agent', exact=True).click()
    stale = mcp('move')
    expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible()
    before = positions()
    second = editor_context(browser,viewport={'width': 1280, 'height': 800})
    second.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p2 = second.new_page(); p2.goto('http://localhost:5173', wait_until='networkidle')
    p2.locator('.group-row').filter(has_text='Agent 组合').click(); p2.keyboard.press('Control+Shift+g')
    until(lambda: len(groups()) == 1, '另一会话可解组，保留当前正式稿位置')
    p.get_by_role('button', name='应用修改', exact=True).click()
    expect(p.get_by_text('内容冲突', exact=True)).to_be_visible()
    assert positions() == before
    passed('解组后旧的 Agent 整组移动提案被拒绝，不静默覆盖')
    p.get_by_role('button', name='属性', exact=True).click(); p.locator('.group-row').click()
    p.get_by_role('tab', name='排列', exact=True).click()
    p.screenshot(path=str(root / '.local/groups-selection.png'), full_page=True)
    p.set_viewport_size({'width': 1280, 'height': 800}); p.screenshot(path=str(root / '.local/groups-laptop.png'), full_page=True)
    assert p.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert not errors, errors
    passed('组合界面无整页横向溢出，浏览器无异常')
    second.close(); browser.close()

(root / '.local/groups-check.json').write_text(json.dumps({'deckId': deck_id, 'passed': checks, 'pageErrors': errors}, ensure_ascii=False, indent=2) + '\n')
print('Group checks complete:', len(checks), flush=True)
