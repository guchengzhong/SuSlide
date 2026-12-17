from browser_session import editor_context, enable_draft_follow
"""Verify selection and layout with real mouse/keyboard events on an isolated deck."""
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
    req = urllib.request.Request('http://127.0.0.1:3001' + path,
        data=json.dumps(body).encode() if body is not None else None,
        headers={'Authorization': 'Bearer ' + env['SUSLIDE_EDITOR_TOKEN'], 'Content-Type': 'application/json'})
    return json.loads(opener.open(req, timeout=15).read())

deck = request('/api/decks', {'title': '多选与排版验收'})
deck_id, slide_id = deck['id'], deck['slides'][0]['id']
ids = ['layout_' + uuid.uuid4().hex[:12] for _ in range(4)]
objects = []
for index, (x, y, w, h) in enumerate([(80, 40, 1050, 100), (100, 200, 100, 90), (330, 260, 160, 110), (820, 350, 120, 80)]):
    objects.append({'id': ids[index], 'type': 'text' if index == 0 else 'rect', 'name': '标题' if index == 0 else f'卡片 {index}',
        'text': '多选与排版' if index == 0 else '', 'geometry': {'x': x, 'y': y, 'width': w, 'height': h, 'rotation': 0},
        'style': {'fill': ['#FFFFFF', '#F9E2D5', '#DCEBE2', '#DDE6F6'][index], 'stroke': '#C5532F', 'strokeWidth': 0,
                  'color': '#17213B', 'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 36, 'bold': True, 'align': 'left', 'opacity': 1}})
request('/api/decks/' + deck_id + '/operations', {'idempotencyKey': 'layout_seed', 'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': 1}],
    'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': value} for value in objects]})

def current(): return request('/api/decks/' + deck_id)
def elements(): return current()['slides'][0]['elements']
def geometry(id): return next(item['geometry'] for item in elements() if item['id'] == id)
def positions(): return {item['id']: item['geometry'] for item in elements()}
def passed(description):
    checks.append(description)
    print('PASS:', description, flush=True)
def until(predicate, description):
    end = time.time() + 15
    while time.time() < end:
        if predicate():
            expect(p.locator('.save-state')).to_contain_text('已保存')
            passed(description)
            return
        time.sleep(.1)
    p.screenshot(path=str(root / '.local/editing-failure.png'), full_page=True)
    raise AssertionError(description)
def near(a, b): return abs(a - b) < .02
def mouse_near(a, b): return abs(a - b) < 2  # Mouse events use screen pixels at fit zoom.

with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    context = editor_context(browser,viewport={'width': 1440, 'height': 1000})
    context.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p = context.new_page()
    errors = []
    p.on('pageerror', lambda error: errors.append(str(error)))
    p.goto('http://localhost:5173', wait_until='networkidle')

    def select_cards():
        p.get_by_role('button', name='卡片 1', exact=True).click()
        p.get_by_role('button', name='卡片 2', exact=True).click(modifiers=['Shift'])
        p.get_by_role('button', name='卡片 3', exact=True).click(modifiers=['Shift'])
        expect(p.locator('.property-panel .section-title').first).to_contain_text('已选择 3 个对象')
    def point(x, y):
        box = p.locator('.slide-paper').bounding_box()
        return box['x'] + x * box['width'] / 1280, box['y'] + y * box['width'] / 1280
    def drag(x, y, dx, dy, alt=False):
        if alt: p.keyboard.down('Alt')
        p.mouse.move(*point(x, y)); p.mouse.down()
        p.mouse.move(*point(x + dx, y + dy), steps=12)
        p.mouse.up()
        if alt: p.keyboard.up('Alt')

    select_cards()
    p.get_by_role('button', name='卡片 2', exact=True).click(modifiers=['Control'])
    expect(p.locator('.property-panel .section-title').first).to_contain_text('已选择 2 个对象')
    p.get_by_role('button', name='卡片 2', exact=True).click(modifiers=['Shift'])
    passed('Shift/Ctrl 增减多选，面板显示所选数量')
    before = positions(); revision = current()['revision']
    p.get_by_role('tab', name='排列', exact=True).click()
    expect(p.get_by_label('对齐参照')).to_have_value('selection')
    p.get_by_role('button', name='垂直等距', exact=True).click()
    until(lambda: geometry(ids[2])['y'] == 265, '不等高对象按边缘垂直等距分布')
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: positions() == before, '垂直分布可一次撤销')
    revision = current()['revision']
    p.get_by_role('button', name='对象顶端对齐', exact=True).click()
    until(lambda: all(geometry(id)['y'] == 200 for id in ids[1:]), '多个对象按所选范围顶端对齐')
    assert current()['revision'] == revision + 1
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: positions() == before, '一次撤销恢复整组排版')
    p.get_by_role('button', name='重做', exact=True).click()
    until(lambda: all(geometry(id)['y'] == 200 for id in ids[1:]), '一次重做恢复整组排版')
    p.get_by_role('button', name='水平等距', exact=True).click()
    until(lambda: geometry(ids[2])['x'] == 430, '不等宽对象按边缘水平等距分布')
    p.get_by_label('对齐参照').select_option('slide')
    p.get_by_role('button', name='页面垂直居中', exact=True).click()
    until(lambda: all(near(geometry(id)['y'] + geometry(id)['height'] / 2, 360) for id in ids[1:]), '多选可切换为相对页面对齐')
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: all(geometry(id)['y'] == 200 for id in ids[1:]), '撤销相对页面的整组对齐')
    p.get_by_label('对齐参照').select_option('selection')

    second = editor_context(browser,viewport={'width': 1280, 'height': 800})
    second.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p2 = second.new_page(); p2.goto('http://localhost:5173', wait_until='networkidle')
    p2.get_by_role('button', name='卡片 1', exact=True).click()
    before = positions(); revision = current()['revision']
    g = before[ids[1]]
    drag(g['x'] + g['width'] / 2, g['y'] + g['height'] / 2, 57, 43, alt=True)
    until(lambda: all(mouse_near(geometry(id)['x'], before[id]['x'] + 57) and mouse_near(geometry(id)['y'], before[id]['y'] + 43) for id in ids[1:]), '真实鼠标整体拖动保持所有相对位置')
    for id in ids[2:]:
        assert near(geometry(id)['x'] - geometry(ids[1])['x'], before[id]['x'] - before[ids[1]]['x'])
        assert near(geometry(id)['y'] - geometry(ids[1])['y'], before[id]['y'] - before[ids[1]]['y'])
    assert current()['revision'] == revision + 1, 'A single group drag must create exactly one transaction'
    expect(p2.get_by_label('对象x')).to_have_value(str(round(geometry(ids[1])['x'])))
    passed('整组拖动一次提交，另一浏览器实时收到结果')
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: positions() == before, '整组拖动可一次撤销')
    revision = current()['revision']
    p.mouse.move(*point(140, 240)); p.mouse.down(); p.mouse.move(*point(190, 270), steps=8)
    p.keyboard.press('Escape'); p.mouse.up()
    expect(p.locator('.layer-row[aria-pressed=true]')).to_have_count(0)
    assert positions() == before and current()['revision'] == revision
    passed('Escape 可取消正在进行的整组拖动而不保存')
    select_cards()

    # Drag the bottom-right transformer handle of the most recently selected object.
    revision = current()['revision']
    last = geometry(ids[3])
    drag(last['x'] + last['width'] + 2, last['y'] + last['height'] + 2, 40, 30)
    until(lambda: all(geometry(id)['width'] > before[id]['width'] + 2 for id in ids[1:]), '多选对象可一起缩放')
    assert current()['revision'] == revision + 1
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: positions() == before, '整组缩放可一次撤销')
    last = geometry(ids[3])
    center_x, center_y = point(last['x']+last['width']/2,last['y']+last['height']/2)
    handle_x, handle_y = point(last['x']+last['width']/2,last['y']-2)
    handle_y -= 24
    radius = center_y - handle_y
    revision = current()['revision']
    p.mouse.move(handle_x, handle_y); p.mouse.down(); p.mouse.move(center_x + radius, center_y, steps=15); p.mouse.up()
    until(lambda: all(abs(geometry(id)['rotation'] - 90) < 2 for id in ids[1:]), '多选对象围绕最后选中的对象旋转')
    assert current()['revision'] == revision + 1
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: positions() == before, '整组旋转可一次撤销')

    p.get_by_label('幻灯片编辑区', exact=True).focus()
    p.keyboard.press('ArrowRight'); p.keyboard.press('Shift+ArrowDown')
    for _ in range(5): p.keyboard.press('ArrowLeft')
    until(lambda: all(near(geometry(id)['x'], before[id]['x'] - 4) and near(geometry(id)['y'], before[id]['y'] + 10) for id in ids[1:]), '连续方向键与 Shift 加速不丢失移动')
    p.keyboard.press('Escape')
    p.mouse.click(*point(geometry(ids[1])['x'] + 30, geometry(ids[1])['y'] + 30))
    p.keyboard.down('Shift'); p.mouse.click(*point(geometry(ids[2])['x'] + 30, geometry(ids[2])['y'] + 30)); p.keyboard.up('Shift')
    expect(p.locator('.property-panel .section-title').first).to_contain_text('已选择 2 个对象')
    p.keyboard.down('Control'); p.mouse.click(*point(geometry(ids[1])['x'] + 30, geometry(ids[1])['y'] + 30)); p.keyboard.up('Control')
    expect(p.locator('.property-panel .section-title').first).to_contain_text('卡片 2')
    passed('画布上的 Shift/Ctrl 点击可以增减对象选择')
    p.keyboard.press('Escape')
    drag(80, 180, 1050, 270)
    expect(p.locator('.property-panel .section-title').first).to_contain_text('已选择 3 个对象')
    passed('空白处拖动框选多个对象')
    p.keyboard.press('Control+a')
    expect(p.locator('.property-panel .section-title').first).to_contain_text('已选择 4 个对象')
    p.keyboard.press('Escape')
    expect(p.locator('.property-panel .section-title').first).to_contain_text('页面设置')
    passed('Ctrl+A 全选，Escape 清空选择')

    select_cards(); before = positions(); revision = current()['revision']
    p.keyboard.press('Control+c'); p.keyboard.press('Control+v')
    until(lambda: len(elements()) == 7, '批量复制粘贴创建独立对象')
    copies = [item for item in elements() if item['id'] not in ids]
    assert len({item['id'] for item in copies}) == 3
    for copy, source_id in zip(copies, ids[1:]):
        assert near(copy['geometry']['x'], before[source_id]['x'] + 24)
        assert near(copy['geometry']['y'], before[source_id]['y'] + 24)
    assert current()['revision'] == revision + 1
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: positions() == before, '一次撤销移除全部粘贴对象')
    select_cards(); p.keyboard.press('Control+x')
    until(lambda: len(elements()) == 1, '批量剪切一次移除所选对象')
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: positions() == before, '一次撤销批量剪切并恢复对象')
    select_cards(); p.keyboard.press('Delete')
    until(lambda: len(elements()) == 1, '批量删除一次提交')
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: positions() == before, '一次撤销批量删除')

    select_cards()
    g = geometry(ids[1]); p.mouse.click(*point(g['x'] + 30, g['y'] + 30), button='right')
    menu = p.get_by_role('menu', name='画布右键菜单')
    expect(menu).to_be_visible(); expect(p.get_by_role('menuitem', name='水平等距', exact=True)).to_be_enabled()
    expect(p.locator('.property-panel .section-title').first).to_contain_text('已选择 3 个对象')
    p.keyboard.press('End'); expect(p.get_by_role('menuitem', name='删除对象', exact=True)).to_be_focused()
    p.keyboard.press('Escape'); expect(menu).to_have_count(0)
    passed('右键保留多选，菜单支持键盘导航与 Escape')
    p.mouse.click(*point(g['x'] + 30, g['y'] + 30), button='right')
    p.get_by_role('menuitem', name='置于底层', exact=True).click()
    until(lambda: elements()[-1]['id'] == ids[0], '右键操作批量调整层级并保留内部顺序')
    assert [item['id'] for item in elements()[:3]] == ids[1:]
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: [item['id'] for item in elements()] == ids, '批量层级调整可一次撤销')
    p.mouse.click(*point(1240, 680), button='right')
    expect(menu).to_be_visible(); expect(p.get_by_role('menuitem', name='删除对象', exact=True)).to_be_disabled()
    bounds = menu.bounding_box()
    assert bounds['x'] >= 0 and bounds['y'] >= 0 and bounds['x'] + bounds['width'] <= 1440 and bounds['y'] + bounds['height'] <= 1000
    p.keyboard.press('Escape')
    passed('空白处右键清空选择，菜单位置不超出视口')

    p.get_by_role('button', name='卡片 1', exact=True).click()
    g = geometry(ids[1]); drag(g['x'] + 30, g['y'] + 30, 592 - g['x'], 40)
    until(lambda: near(geometry(ids[1])['x'], 590), '真实拖动吸附到页面中心线')
    p.get_by_role('tab', name='视图', exact=True).click()
    p.get_by_role('button', name='智能吸附', exact=True).click()
    expect(p.get_by_role('button', name='智能吸附', exact=True)).to_have_attribute('aria-pressed', 'false')
    g = geometry(ids[1]); drag(g['x'] + 30, g['y'] + 30, 4, 24)
    until(lambda: mouse_near(geometry(ids[1])['x'], 594), '关闭吸附后保留鼠标拖动位置')
    p.get_by_role('button', name='智能吸附', exact=True).click()
    g = geometry(ids[1]); drag(g['x'] + 30, g['y'] + 30, 593 - g['x'], 24, alt=True)
    until(lambda: mouse_near(geometry(ids[1])['x'], 593), '按住 Alt 临时绕过吸附')
    g = geometry(ids[1]); drag(g['x'] + 30, g['y'] + 30, 0, 24)
    until(lambda: near(geometry(ids[1])['x'], 590), '松开 Alt 恢复智能吸附')

    p.reload(wait_until='networkidle')
    p.get_by_role('button', name='卡片 1', exact=True).click()
    expect(p.get_by_label('对象x')).to_have_value('590')
    p.get_by_role('button', name='标题', exact=True).click()
    field = p.get_by_label('文字内容', exact=True); field.focus(); p.keyboard.press('Control+a')
    assert p.evaluate('document.activeElement.selectionStart === 0 && document.activeElement.selectionEnd === document.activeElement.value.length')
    assert p.locator('.layer-row[aria-pressed=true]').count() == 1
    passed('刷新恢复排版；文本框中的 Ctrl+A 保留原生选字行为')

    # Use the real MCP transport to propose a multi-object layout edit.
    p.get_by_role('button', name='Agent 工作区', exact=True).click()
    enable_draft_follow(p)
    before = positions()
    probe = r'''
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const deckId = process.argv[1];
const client = new Client({ name: 'suslide-layout-probe', version: '0.1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'), { requestInit: { headers: { Authorization: `Bearer ${process.env.SUSLIDE_AGENT_TOKEN}` } } }));
async function tool(name, args) { const result = await client.callTool({ name, arguments: args }); if (result.isError) throw new Error(JSON.stringify(result)); return JSON.parse(result.content.find(item => item.type === 'text').text); }
try {
  const snapshot = await tool('presentation_inspect', { deckId });
  const objects = snapshot.objects.filter(item => item.type === 'rect');
  const result = await tool('proposal_create', { deckId, title: '批量移动三个卡片', idempotencyKey: `layout_${crypto.randomUUID()}`,
    readSet: objects.map(item => ({ targetId: item.objectId, field: 'geometry', version: item.fieldVersions.geometry })),
    ops: objects.map(item => ({ type: 'setGeometry', slideId: item.slideId, objectId: item.objectId, geometry: { x: item.geometry.x + 18 } })) });
  console.log(JSON.stringify(result));
} finally { await client.close(); }
'''
    result = subprocess.run(['node', '--env-file=.env', '--input-type=module', '--eval', probe, deck_id], cwd=root, capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stderr
    expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible()
    expect(p.locator('.change-item')).to_have_count(3)
    assert positions() == before
    p.locator('.change-label').last.click()
    p.get_by_role('button', name='属性', exact=True).click()
    expect(p.get_by_label('对象x')).to_have_value(str(round(before[ids[3]]['x'] + 18)))
    expect(p.get_by_label('对象x')).to_be_disabled()
    passed('真实 MCP 批量提案实时预览、逐项定位，正式稿不变')
    p.locator('.right-tabs').get_by_role('button', name='Agent').click()
    p.screenshot(path=str(root / '.local/editing-agent.png'), full_page=True)
    p.get_by_role('button', name='应用修改', exact=True).click()
    until(lambda: all(near(geometry(id)['x'], before[id]['x'] + 18) for id in ids[1:]), '批准 MCP 提案后整组应用')
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: positions() == before, '一次撤销整组 Agent 排版')

    with p.expect_download() as download:
        p.get_by_role('button', name='导出 PPTX', exact=True).click()
    destination = root / '.local/editing-verified.pptx'; download.value.save_as(str(destination))
    with zipfile.ZipFile(destination) as package:
        node = ET.fromstring(package.read('ppt/slides/slide1.xml'))
        ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main', 'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}
        shapes = node.findall('.//p:sp', ns)
        assert len(shapes) == 4
        for shape in shapes:
            id = shape.find('./p:nvSpPr/p:cNvPr', ns).get('name')
            off = shape.find('./p:spPr/a:xfrm/a:off', ns)
            g = geometry(id)
            assert abs(int(off.get('x')) - round(g['x'] * 9525)) <= 1
            assert abs(int(off.get('y')) - round(g['y'] * 9525)) <= 1
    passed('PPTX 原生对象数量和实际排版坐标正确')

    p.get_by_role('button', name='属性', exact=True).click()
    select_cards(); p.get_by_role('tab', name='排列', exact=True).click()
    p.screenshot(path=str(root / '.local/editing-selection.png'), full_page=True)
    p.set_viewport_size({'width': 1280, 'height': 800})
    p.screenshot(path=str(root / '.local/editing-laptop.png'), full_page=True)
    assert p.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert not errors, errors
    passed('多选界面在 1280×800 无整页横向溢出，浏览器无异常')
    second.close(); browser.close()

(root / '.local/editing-check.json').write_text(json.dumps({'deckId': deck_id, 'passed': checks, 'pageErrors': errors}, ensure_ascii=False, indent=2) + '\n')
print('Editing checks complete:', len(checks), flush=True)
