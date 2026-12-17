from browser_session import editor_context
"""Exercise persistent object locking/visibility and native export in a real browser."""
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
    req = urllib.request.Request('http://127.0.0.1:3001' + path, data=json.dumps(body).encode() if body is not None else None,
        headers={'Authorization': 'Bearer ' + env['SUSLIDE_EDITOR_TOKEN'], 'Content-Type': 'application/json'})
    return json.loads(opener.open(req, timeout=15).read())
deck = request('/api/decks', {'title': '对象保护与可见性验收'})
deck_id, slide_id = deck['id'], deck['slides'][0]['id']
ids = ['state_' + uuid.uuid4().hex[:12] for _ in range(2)]
objects = []
for i, (name, kind, x, y, w, h) in enumerate([('测试标题', 'text', 120, 100, 800, 110), ('测试色块', 'rect', 200, 300, 240, 150)]):
    objects.append({'id': ids[i], 'type': kind, 'name': name, 'text': '锁定保护，按需显示。' if kind == 'text' else '',
        'geometry': {'x': x, 'y': y, 'width': w, 'height': h, 'rotation': 0},
        'style': {'fill': '#C5532F', 'stroke': '#C5532F', 'strokeWidth': 0, 'color': '#17213B', 'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 30, 'bold': True, 'align': 'left', 'opacity': 1}})
request('/api/decks/' + deck_id + '/operations', {'idempotencyKey': 'seed_state', 'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': 1}],
    'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': value} for value in objects]})
def current(): return request('/api/decks/' + deck_id)
def slide(): return current()['slides'][0]
def element(id): return next(e for e in slide()['elements'] if e['id'] == id)
def passed(label):
    checks.append(label); print('PASS:', label, flush=True)
def until(predicate, label):
    end = time.time() + 15
    while time.time() < end:
        if predicate():
            expect(p.locator('.save-state')).to_contain_text('已保存'); passed(label); return
        time.sleep(.1)
    p.screenshot(path=str(root / '.local/object-state-failure.png'), full_page=True)
    raise AssertionError(label)

with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    context = editor_context(browser,viewport={'width': 1440, 'height': 1000})
    context.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p = context.new_page(); errors = []
    p.on('pageerror', lambda error: errors.append(str(error)))
    p.goto('http://localhost:5173', wait_until='networkidle')
    p.get_by_role('button', name='测试色块', exact=True).click()
    p.get_by_role('button', name='锁定测试色块', exact=True).click()
    until(lambda: element(ids[1]).get('locked'), '选择面板锁定对象并持久化')
    expect(p.get_by_label('对象x')).to_be_disabled()
    expect(p.get_by_role('button', name='删除对象', exact=True)).to_be_disabled()
    expect(p.get_by_role('button', name='隐藏测试色块', exact=True)).to_be_disabled()
    before = element(ids[1]); revision = current()['revision']
    p.get_by_label('幻灯片编辑区', exact=True).focus(); p.keyboard.press('ArrowRight'); p.keyboard.press('Delete')
    def point(x, y):
        box = p.locator('.slide-paper').bounding_box()
        return box['x'] + x * box['width'] / 1280, box['y'] + y * box['width'] / 1280
    p.mouse.move(*point(300, 360)); p.mouse.down(); p.mouse.move(*point(350, 390), steps=10); p.mouse.up()
    assert element(ids[1]) == before and current()['revision'] == revision
    passed('锁定对象不能通过属性、键盘或真实鼠标移动/删除')
    p.reload(wait_until='networkidle'); p.get_by_role('button', name='测试色块', exact=True).click()
    expect(p.get_by_label('对象x')).to_be_disabled()
    passed('刷新恢复锁定状态')
    p.get_by_role('button', name='解锁测试色块', exact=True).click()
    until(lambda: not element(ids[1]).get('locked'), '选择面板可显式解锁')
    expect(p.get_by_label('对象x')).to_be_enabled()
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: element(ids[1]).get('locked'), '撤销解锁恢复保护')
    p.get_by_role('button', name='重做', exact=True).click()
    until(lambda: not element(ids[1]).get('locked'), '重做解锁')

    def pixel_visible(visible):
        box = p.locator('.slide-paper').bounding_box(); scale = box['width'] / 1280
        x, y = round(320 * scale), round(375 * scale)
        p.wait_for_function('''({x,y,visible})=>{const c=document.querySelector('.slide-paper canvas');if(!c)return false;const v=c.getContext('2d').getImageData(x,y,1,1).data;return visible ? v[0]===197&&v[1]===83&&v[2]===47 : v[0]===255&&v[1]===255&&v[2]===255}''', arg={'x': x, 'y': y, 'visible': visible})
    pixel_visible(True)
    p.get_by_role('button', name='隐藏测试色块', exact=True).click()
    until(lambda: element(ids[1]).get('hidden'), '选择面板隐藏对象但保留原生数据')
    pixel_visible(False)
    p.reload(wait_until='networkidle'); expect(p.get_by_role('button', name='显示测试色块', exact=True)).to_be_visible(); pixel_visible(False)
    passed('隐藏状态刷新后保留，真实画布不显示对象像素')
    p.get_by_role('button', name='显示测试色块', exact=True).click()
    until(lambda: not element(ids[1]).get('hidden'), '选择面板恢复显示对象')
    pixel_visible(True)
    p.get_by_role('button', name='测试标题', exact=True).click()
    p.get_by_role('button', name='测试色块', exact=True).click(modifiers=['Shift']); p.keyboard.press('Control+g')
    until(lambda: len(slide().get('groups', [])) == 1, '为整组保护创建组合')
    p.get_by_role('button', name='锁定组合 1', exact=True).click()
    until(lambda: all(e.get('locked') for e in slide()['elements']), '组合锁定原子保护全部成员')
    p.get_by_role('tab', name='排列', exact=True).click()
    expect(p.get_by_role('button', name='取消组合', exact=True)).to_be_disabled()
    revision = current()['revision']; p.get_by_label('幻灯片编辑区', exact=True).focus(); p.keyboard.press('Control+Shift+g')
    assert current()['revision'] == revision and len(slide().get('groups', [])) == 1
    passed('锁定组合不能解组绕过保护')
    p.keyboard.press('Control+c'); p.keyboard.press('Control+v')
    until(lambda: len(slide().get('groups', [])) == 2 and len(slide()['elements']) == 4, '锁定对象可复制，副本默认解锁且源对象保持锁定')
    assert all(element(id).get('locked') for id in ids)
    assert all(not e.get('locked') for e in slide()['elements'] if e['id'] not in ids)
    p.keyboard.press('Delete')
    until(lambda: len(slide()['elements']) == 2, '副本可独立删除，不影响受保护源对象')
    p.locator('.group-row').click(); p.get_by_role('button', name='解锁组合 1', exact=True).click()
    until(lambda: all(not e.get('locked') for e in slide()['elements']), '整组显式解锁')
    p.get_by_role('button', name='隐藏组合 1', exact=True).click()
    until(lambda: all(e.get('hidden') for e in slide()['elements']), '整组隐藏同步更新全部成员')
    p.get_by_role('button', name='锁定组合 1', exact=True).click()
    until(lambda: all(e.get('locked') for e in slide()['elements']), '隐藏对象仍可锁定保护')
    with p.expect_download() as download:
        p.get_by_role('button', name='导出 PPTX', exact=True).click()
    destination = root / '.local/object-state-verified.pptx'; download.value.save_as(str(destination))
    with zipfile.ZipFile(destination) as package:
        xml = ET.fromstring(package.read('ppt/slides/slide1.xml'))
        ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main', 'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}
        group = xml.find('.//p:grpSp', ns)
        assert group.find('p:nvGrpSpPr/p:cNvPr', ns).get('hidden') == '1'
        assert group.find('p:nvGrpSpPr/p:cNvGrpSpPr/a:grpSpLocks', ns).get('noMove') == '1'
        assert len(group.findall('p:sp', ns)) == 2
        for shape in group.findall('p:sp', ns):
            assert shape.find('p:nvSpPr/p:cNvPr', ns).get('hidden') == '1'
            assert shape.find('p:nvSpPr/p:cNvSpPr/a:spLocks', ns).get('noResize') == '1'
    passed('导出保留隐藏对象及原生组合/几何锁定标记')
    p.get_by_role('button', name='解锁组合 1', exact=True).click()
    until(lambda: all(not e.get('locked') for e in slide()['elements']), '恢复整组可编辑状态')
    p.get_by_role('button', name='显示组合 1', exact=True).click()
    until(lambda: all(not e.get('hidden') for e in slide()['elements']), '恢复整组可见状态')
    p.get_by_role('button', name='锁定组合 1', exact=True).click()
    until(lambda: all(e.get('locked') for e in slide()['elements']), '锁定状态在组合面板显示')
    p.get_by_role('button', name='复制页面', exact=True).click()
    until(lambda: len(current()['slides']) == 2, '复制页面保留成员的锁定状态')
    assert all(e.get('locked') for e in current()['slides'][1]['elements'])
    expect(p.get_by_role('button', name='删除页面', exact=True)).to_be_disabled()
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: len(current()['slides']) == 1, '未改动的锁定副本页面可直接撤销创建')
    p.locator('.group-row').click()
    p.screenshot(path=str(root / '.local/object-state-selection.png'), full_page=True)
    p.set_viewport_size({'width': 1280, 'height': 800}); p.screenshot(path=str(root / '.local/object-state-laptop.png'), full_page=True)
    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
    assert not errors, errors
    passed('锁定/隐藏选择面板无整页横向溢出，浏览器无异常')
    browser.close()

(root / '.local/object-state-check.json').write_text(json.dumps({'deckId': deck_id, 'passed': checks, 'pageErrors': errors}, ensure_ascii=False, indent=2) + '\n')
print('Object state checks complete:', len(checks), flush=True)
