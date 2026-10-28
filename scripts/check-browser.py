from browser_session import editor_context
"""Browser acceptance checks against the running local prototype."""
from pathlib import Path
import base64
import json
import re
import struct
import subprocess
import time
import urllib.request
import uuid
import zipfile
import zlib
import xml.etree.ElementTree as ET
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parent.parent
output = root / '.local'
env = dict(line.split('=', 1) for line in (root / '.env').read_text().splitlines() if '=' in line)
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
checks = []
def request(path, data=None):
    payload = None if data is None else json.dumps(data, ensure_ascii=False).encode()
    req = urllib.request.Request('http://127.0.0.1:3001' + path, data=payload,
        headers={'Authorization': 'Bearer ' + env['MAPPT_EDITOR_TOKEN'], 'Content-Type': 'application/json'})
    return json.loads(opener.open(req, timeout=15).read())
def current():
    return request('/api/decks/' + deck_id)
def wait_for(predicate, description, seconds=12):
    until = time.time() + seconds
    while time.time() < until:
        value = current()
        if predicate(value):
            checks.append(description)
            print('PASS:', description, flush=True)
            return value
        time.sleep(.15)
    raise AssertionError(description)
def seed_element(id, type, text='', x=100, y=200, width=1000, height=100):
    return {'id': id, 'type': type, 'name': '标题' if type == 'text' else '矩形', 'text': text,
        'geometry': {'x': x, 'y': y, 'width': width, 'height': height, 'rotation': 0},
        'style': {'fill': '#E7EEFF', 'stroke': '#536FE7', 'strokeWidth': 0, 'color': '#17213B',
                  'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 38, 'bold': True, 'align': 'left', 'opacity': 1}}

deck = request('/api/decks', {'title': '浏览器验收 · 通用 PPT'})
deck_id, slide_id = deck['id'], deck['slides'][0]['id']
title_id = 'browser_title_' + uuid.uuid4().hex[:10]
element = seed_element(title_id, 'text', '浏览器验收标题')
deck = request('/api/decks/' + deck_id + '/operations', {'idempotencyKey': 'browser_seed',
    'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': 1}],
    'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': element}]})['deck']

def text_value(value):
    return next(e for s in value['slides'] for e in s['elements'] if e['id'] == title_id)['text']
def title_element(value):
    return next(e for s in value['slides'] for e in s['elements'] if e['id'] == title_id)

with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    context = editor_context(browser,viewport={'width': 1440, 'height': 1000})
    context.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto('http://127.0.0.1:5173', wait_until='networkidle', timeout=60000)
    expect(page.get_by_label('文稿名称')).to_have_value('浏览器验收 · 通用 PPT')
    page.get_by_role('button', name='标题', exact=True).click()
    field = page.get_by_label('文字内容', exact=True)
    field.fill('手工编辑中文标题')
    field.press('Tab')
    wait_for(lambda d: text_value(d) == '手工编辑中文标题', '属性面板编辑中文并保存')
    page.get_by_role('button', name='在画布中编辑', exact=True).click()
    overlay = page.get_by_label('画布文字编辑')
    overlay.fill('画布中的中文编辑')
    overlay.press('Control+Enter')
    wait_for(lambda d: text_value(d) == '画布中的中文编辑', '画布 HTML 输入层提交中文')

    page.reload(wait_until='networkidle')
    page.get_by_role('button', name='标题', exact=True).click()
    expect(page.get_by_label('文字内容', exact=True)).to_have_value('画布中的中文编辑')
    checks.append('刷新恢复已保存文稿')

    g = title_element(current())['geometry']
    box = page.locator('.slide-paper').bounding_box()
    scale = box['width'] / 1280
    x, y = box['x'] + (g['x'] + 80) * scale, box['y'] + (g['y'] + 35) * scale
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 55, y + 35, steps=10)
    page.mouse.up()
    wait_for(lambda d: title_element(d)['geometry']['x'] > g['x'] + 20, '真实鼠标拖动对象并持久化')

    context.set_offline(True)
    field = page.get_by_label('文字内容', exact=True)
    field.fill('断线期间保留的修改')
    field.press('Tab')
    expect(page.locator('.save-state')).to_contain_text('待重新保存', timeout=10000)
    assert json.loads(page.evaluate('localStorage.getItem("mappt.pending.v1.local-editor")'))
    context.set_offline(False)
    wait_for(lambda d: text_value(d) == '断线期间保留的修改', '断网候选保留与重连提交', seconds=20)

    page2_context = editor_context(browser,viewport={'width': 1440, 'height': 1000})
    page2_context.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    page2 = page2_context.new_page()
    page2.goto('http://127.0.0.1:5173', wait_until='networkidle')
    page2.get_by_role('button', name='标题', exact=True).click()
    second_field = page2.get_by_label('文字内容', exact=True)
    second_field.focus()
    second_field.fill('旧会话的候选文字')
    field.fill('另一个会话的最新文字')
    field.press('Tab')
    wait_for(lambda d: text_value(d) == '另一个会话的最新文字', '第一会话修改成功')
    second_field.press('Tab')
    expect(page2.locator('.save-state')).to_contain_text('有修改待处理')
    assert text_value(current()) == '另一个会话的最新文字'
    checks.append('两个浏览器会话同字段冲突，保留新内容与本地候选')
    page2_context.close()

    page.get_by_role('tab', name='插入', exact=True).click()
    page.get_by_role('button', name='矩形', exact=True).click()
    wait_for(lambda d: any(e['type'] == 'rect' for s in d['slides'] for e in s['elements']), '插入原生矩形')
    expect(page.locator('.property-panel .section-title').first).to_contain_text('矩形')
    page.get_by_label('对象width').fill('330')
    page.get_by_label('对象width').press('Tab')
    wait_for(lambda d: any(e['type'] == 'rect' and e['geometry']['width'] == 330 for s in d['slides'] for e in s['elements']), '属性面板调整尺寸')
    page.get_by_role('button', name='椭圆', exact=True).click()
    wait_for(lambda d: any(e['type'] == 'ellipse' for s in d['slides'] for e in s['elements']), '插入原生椭圆')

    def chunk(name, data):
        return struct.pack('>I', len(data)) + name + data + struct.pack('>I', zlib.crc32(name + data) & 0xffffffff)
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(b'\x00\x53\x6f\xe7\xff')) + chunk(b'IEND', b'')
    pixel = output / 'test-pixel.png'
    pixel.write_bytes(png)
    page.locator('input[type=file]').set_input_files(str(pixel))
    wait_for(lambda d: any(e['type'] == 'image' for s in d['slides'] for e in s['elements']), '上传 PNG 并创建图片对象')
    expect(page.locator('.property-panel .section-title').first).to_contain_text('test-pixel.png')
    image = next(e for s in current()['slides'] for e in s['elements'] if e['type'] == 'image')
    image_box = image['geometry']
    image_scale = page.locator('.slide-paper').bounding_box()['width'] / 1280
    point = [round((image_box['x'] + image_box['width'] / 2) * image_scale), round((image_box['y'] + image_box['height'] / 2) * image_scale)]
    page.wait_for_function('''(p) => {const canvas=document.querySelector('.slide-paper canvas');if(!canvas)return false;const v=canvas.getContext('2d').getImageData(p[0],p[1],1,1).data;return v[0]===83&&v[1]===111&&v[2]===231&&v[3]===255}''', arg=point, timeout=10000)
    checks.append('图片像素在真实画布上正确呈现')
    page.get_by_label('不透明度', exact=True).fill('50')
    page.get_by_label('不透明度', exact=True).press('Tab')
    wait_for(lambda d: any(e['type'] == 'image' and e['style']['opacity'] == .5 for s in d['slides'] for e in s['elements']), '修改图片透明度')
    with page.expect_download() as image_download:
        page.get_by_role('button', name='导出 PPTX', exact=True).click()
    image_download.value.save_as(str(output / 'image-acceptance.pptx'))
    with zipfile.ZipFile(output / 'image-acceptance.pptx') as package:
        node = ET.fromstring(package.read('ppt/slides/slide1.xml'))
        ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main', 'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}
        pictures = node.findall('.//p:pic', ns)
        assert len(pictures) == 1
        assert pictures[0].find('.//a:alphaModFix', ns).attrib['amt'] == '50000'
    checks.append('PPTX 保留原生图片对象及透明度')
    page.get_by_role('tab', name='开始', exact=True).click()
    page.get_by_role('button', name='删除对象', exact=True).click()
    wait_for(lambda d: not any(e['type'] == 'image' for s in d['slides'] for e in s['elements']), '删除图片对象')

    page.get_by_role('button', name='新建页面', exact=True).click()
    wait_for(lambda d: len(d['slides']) == 2, '新增页面')
    page.get_by_role('button', name='复制页面', exact=True).click()
    wait_for(lambda d: len(d['slides']) == 3, '复制页面')
    page.get_by_role('button', name='删除页面', exact=True).click()
    wait_for(lambda d: len(d['slides']) == 2, '删除页面')
    page.get_by_role('button', name='撤销', exact=True).click()
    wait_for(lambda d: len(d['slides']) == 3, '撤销删除页面')
    page.get_by_role('button', name='重做', exact=True).click()
    wait_for(lambda d: len(d['slides']) == 2, '重做删除页面')

    page.get_by_role('button', name='Agent 工作区').click()
    page.get_by_label('跟随 Agent', exact=True).click()
    probe = subprocess.run(['node', '--env-file=.env', '--import', 'tsx', 'scripts/mcp-probe.ts', deck_id, 'MCP 实时协作的新标题'], cwd=root, capture_output=True, text=True, timeout=30)
    assert probe.returncode == 0, probe.stderr
    proposal = json.loads(probe.stdout.strip())
    expect(page.get_by_text('MCP 实时协作的新标题', exact=True)).to_be_visible(timeout=10000)
    expect(page.get_by_text('Agent 草稿预览', exact=True)).to_be_visible()
    assert text_value(current()) == '另一个会话的最新文字'
    page.screenshot(path=str(output / 'agent-live-preview.png'), full_page=True)
    checks.append('真实 MCP 提案实时展示、草稿高亮且正式稿不变')
    page.get_by_role('button', name='应用修改', exact=True).click()
    wait_for(lambda d: text_value(d) == 'MCP 实时协作的新标题', '用户在前端批准 MCP 修改')

    with page.expect_download() as download:
        page.get_by_role('button', name='导出 PPTX', exact=True).click()
    download.value.save_as(str(output / 'browser-acceptance.pptx'))
    checks.append('浏览器下载可编辑 PPTX')
    page.reload(wait_until='networkidle')
    page.get_by_role('button', name='选择第 1 页', exact=True).click()
    page.get_by_role('button', name='标题', exact=True).click()
    expect(page.get_by_label('文字内容', exact=True)).to_have_value('MCP 实时协作的新标题')
    checks.append('重开页面保留已批准 Agent 修改')
    page.get_by_role('button', name='演示', exact=True).click()
    page.get_by_role('button', name='下一页', exact=True).click()
    expect(page.locator('.presentation-controls')).to_contain_text('2 / 2')
    page.keyboard.press('Escape')
    expect(page.locator('.presentation-overlay')).to_have_count(0)
    checks.append('站内演示、翻页和退出')
    page.screenshot(path=str(output / 'editor-verified.png'), full_page=True)
    assert not errors, errors
    browser.close()

(output / 'browser-check.json').write_text(json.dumps({'deckId': deck_id, 'passed': checks, 'pageErrors': errors}, ensure_ascii=False, indent=2) + '\n')
print('Browser checks complete:', len(checks), flush=True)
