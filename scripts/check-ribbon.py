from browser_session import editor_context
"""Exercise real ribbon commands against isolated local test documents."""
from pathlib import Path
import json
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
deck = request('/api/decks', {'title': '功能区验收'})
deck_id, slide_id = deck['id'], deck['slides'][0]['id']
def object_input(id, kind, name, x, y, width, height):
    return {'id': id, 'type': kind, 'name': name, 'text': '完整的 PPT 功能区' if kind == 'text' else '',
        'geometry': {'x': x, 'y': y, 'width': width, 'height': height, 'rotation': 0},
        'style': {'fill': '#E7EEFF', 'stroke': '#536FE7', 'strokeWidth': 0, 'color': '#17213B',
                  'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 28, 'bold': False, 'align': 'left', 'opacity': 1}}
title_id, box_id = 'title_' + uuid.uuid4().hex[:10], 'box_' + uuid.uuid4().hex[:10]
objects = [object_input(title_id, 'text', '验收标题', 100, 80, 1000, 120), object_input(box_id, 'rect', '验收矩形', 100, 300, 260, 150)]
request('/api/decks/' + deck_id + '/operations', {'idempotencyKey': 'ribbon_seed', 'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': 1}], 'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': item} for item in objects]})
def current(): return request('/api/decks/' + deck_id)
def element(id): return next(e for s in current()['slides'] for e in s['elements'] if e['id'] == id)
def until(predicate, description):
    end = time.time() + 12
    while time.time() < end:
        if predicate():
            checks.append(description)
            print('PASS:', description, flush=True)
            return
        time.sleep(.12)
    raise AssertionError(description)

with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    b = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    context = editor_context(b,permissions=['clipboard-read','clipboard-write'],viewport={'width': 1440, 'height': 1000})
    context.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p = context.new_page()
    errors = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.goto('http://localhost:5173', wait_until='networkidle', timeout=60000)
    expect(p.get_by_role('tab', name='开始', exact=True)).to_have_attribute('aria-selected', 'true')
    expect(p.get_by_label('功能区字号')).to_be_disabled()
    p.get_by_role('button', name='文件', exact=True).click()
    expect(p.get_by_role('menu', name='文件菜单')).to_be_visible()
    p.keyboard.press('ArrowDown')
    expect(p.get_by_role('menuitem', name='新建演示文稿', exact=True)).to_be_focused()
    p.keyboard.press('Escape')
    expect(p.get_by_role('menu')).to_have_count(0)
    checks.append('文件菜单打开、键盘选择和 Escape 关闭')

    p.get_by_role('button', name='验收标题', exact=True).click()
    p.get_by_label('功能区字号').fill('42')
    p.get_by_label('功能区字号').press('Tab')
    until(lambda: element(title_id)['style']['fontSizePt'] == 42, '功能区字号保存')
    p.get_by_role('button', name='斜体', exact=True).click()
    until(lambda: element(title_id)['style'].get('italic'), '斜体格式生效')
    p.get_by_role('button', name='下划线', exact=True).click()
    until(lambda: element(title_id)['style'].get('underline'), '下划线格式生效')
    p.get_by_label('功能区行距').select_option('1.5')
    until(lambda: element(title_id)['style'].get('lineHeight') == 1.5, '行距格式生效')
    p.get_by_role('button', name='文字居中', exact=True).click()
    until(lambda: element(title_id)['style']['align'] == 'center', '段落对齐生效')
    p.get_by_role('button', name='复制对象', exact=True).click()
    p.get_by_role('button', name='粘贴', exact=True).click()
    until(lambda: len(current()['slides'][0]['elements']) == 3, '复制粘贴创建独立对象')
    copied = current()['slides'][0]['elements'][-1]
    assert copied['id'] != title_id and copied['text'] == element(title_id)['text']
    p.get_by_role('button', name='剪切', exact=True).click()
    until(lambda: len(current()['slides'][0]['elements']) == 2, '剪切移除原对象')
    p.get_by_role('button', name='粘贴', exact=True).click()
    until(lambda: len(current()['slides'][0]['elements']) == 3, '剪切后粘贴使用新对象 ID')
    assert current()['slides'][0]['elements'][-1]['id'] != copied['id']

    p.get_by_role('button', name='验收矩形', exact=True).click()
    p.get_by_role('tab', name='排列', exact=True).click()
    p.get_by_role('button', name='置于顶层', exact=True).click()
    until(lambda: current()['slides'][0]['elements'][-1]['id'] == box_id, '置于顶层改变实际绘制顺序')
    p.get_by_role('button', name='置于底层', exact=True).click()
    until(lambda: current()['slides'][0]['elements'][0]['id'] == box_id, '置于底层改变实际绘制顺序')
    p.get_by_label('功能区width').fill('400')
    p.get_by_label('功能区width').press('Tab')
    until(lambda: element(box_id)['geometry']['width'] == 400, '功能区调整对象尺寸')
    p.get_by_role('button', name='页面水平居中', exact=True).click()
    until(lambda: element(box_id)['geometry']['x'] == 440, '按幻灯片水平居中')
    p.get_by_role('button', name='页面垂直居中', exact=True).click()
    until(lambda: element(box_id)['geometry']['y'] == 285, '按幻灯片垂直居中')
    p.get_by_role('button', name='向右旋转 90°', exact=True).click()
    until(lambda: element(box_id)['geometry']['rotation'] == 90, '旋转对象')
    p.get_by_role('button', name='页面左对齐', exact=True).click()
    until(lambda: abs(element(box_id)['geometry']['x'] + 125) < .01, '旋转对象按可见边界对齐')
    assert request('/api/decks/' + deck_id + '/check')['warnings'] == []

    before_texts = {e['id']: e['text'] for e in current()['slides'][0]['elements']}
    p.get_by_role('tab', name='设计', exact=True).click()
    p.get_by_role('button', name='午夜蓝', exact=True).click()
    until(lambda: current()['slides'][0]['background'] == '#19243B', '应用当前页配色')
    assert before_texts == {e['id']: e['text'] for e in current()['slides'][0]['elements']}
    assert element(title_id)['style']['italic'] and element(title_id)['style']['underline']
    checks.append('配色保留文字内容和已有文字格式')

    p.get_by_role('tab', name='插入', exact=True).click()
    p.get_by_role('button', name='双栏内容', exact=True).click()
    until(lambda: len(current()['slides']) == 2 and len(current()['slides'][1]['elements']) == 3, '新建双栏版式页面')
    assert {e['name'] for e in current()['slides'][1]['elements']} == {'标题', '左栏正文', '右栏正文'}

    revision = current()['revision']
    p.get_by_role('tab', name='视图', exact=True).click()
    p.get_by_role('button', name='100%', exact=True).click()
    expect(p.locator('.slide-paper')).to_have_css('width', '1280px')
    assert p.locator('.canvas-scroll-area').evaluate('(e)=>e.scrollWidth>e.clientWidth')
    p.get_by_label('缩放比例', exact=True).select_option('125')
    expect(p.locator('.slide-paper')).to_have_css('width', '1600px')
    p.get_by_role('button', name='适应窗口', exact=True).click()
    assert p.locator('.slide-paper').bounding_box()['width'] < 1000
    checks.append('100%/125% 缩放、滚动和适应窗口')
    for label in ['页面网格', '像素标尺', '中心参考线']:
        button = p.get_by_role('button', name=label, exact=True)
        button.click()
        expect(button).to_have_attribute('aria-pressed', 'true')
    expect(p.get_by_label('水平像素标尺')).to_be_visible()
    p.get_by_role('button', name='右侧面板', exact=True).click()
    expect(p.locator('.right-sidebar')).to_have_count(0)
    p.get_by_role('button', name='右侧面板', exact=True).click()
    expect(p.locator('.right-sidebar')).to_have_count(1)
    p.get_by_role('button', name='页面缩略图', exact=True).click()
    expect(p.locator('.slides-sidebar')).to_have_count(0)
    p.get_by_role('button', name='页面缩略图', exact=True).click()
    expect(p.locator('.slides-sidebar')).to_have_count(1)
    assert current()['revision'] == revision
    checks.append('网格、参考线、标尺与面板开关不修改文稿')

    p.get_by_role('button', name='文件', exact=True).click()
    p.get_by_role('menuitem', name='重命名文稿', exact=True).click()
    name = p.get_by_label('文稿名称', exact=True)
    expect(name).to_be_focused()
    name.fill('菜单验收已保存')
    name.press('Control+s')
    until(lambda: current()['title'] == '菜单验收已保存', '文件菜单重命名与 Ctrl+S 提交')
    p.get_by_role('button', name='文件', exact=True).click()
    with p.expect_download() as download:
        p.get_by_role('menuitem', name='导出 PPTX', exact=True).click()
    destination = root / '.local/ribbon-verified.pptx'
    download.value.save_as(str(destination))
    with zipfile.ZipFile(destination) as package:
        ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main', 'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}
        first = ET.fromstring(package.read('ppt/slides/slide1.xml'))
        assert len(first.findall('.//p:sp', ns)) == len(current()['slides'][0]['elements'])
        assert first.find('.//a:rPr[@i="1"][@u="sng"]', ns) is not None
    checks.append('文件菜单导出保留原生文字格式，视图网格不进入 PPTX')

    p.get_by_role('tab', name='开始', exact=True).focus()
    p.keyboard.press('ArrowRight')
    expect(p.get_by_role('tab', name='插入', exact=True)).to_have_attribute('aria-selected', 'true')
    p.keyboard.press('End')
    expect(p.get_by_role('tab', name='Agent', exact=True)).to_have_attribute('aria-selected', 'true')
    expect(p.locator('.agent-panel')).to_be_visible()
    checks.append('键盘切换选项卡并打开 Agent 面板')

    p.get_by_role('button', name='选择第 1 页', exact=True).click()
    p.get_by_role('button', name='属性', exact=True).click()
    p.get_by_role('button', name='验收标题', exact=True).click()
    p.get_by_role('tab', name='开始', exact=True).click()
    p.screenshot(path=str(root / '.local/ribbon-home.png'), full_page=True)
    p.set_viewport_size({'width': 1280, 'height': 800})
    expect(p.locator('.office-ribbon')).to_be_visible()
    p.wait_for_timeout(200)
    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
    p.screenshot(path=str(root / '.local/ribbon-laptop.png'), full_page=True)
    checks.append('1280×800 窗口无整页横向溢出')
    assert not errors, errors
    b.close()

(root / '.local/ribbon-check.json').write_text(json.dumps({'deckId': deck_id, 'passed': checks, 'pageErrors': errors}, ensure_ascii=False, indent=2) + '\n')
print('Ribbon checks complete:', len(checks), flush=True)
