from browser_session import editor_context, enable_draft_follow, pending_edits
"""Actual layout preview/binding, placeholder editing, protection, MCP review and native export."""
from pathlib import Path
import base64
import json
import subprocess
import time
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from playwright.sync_api import sync_playwright, expect
root = Path(__file__).resolve().parent.parent
env = dict(line.split('=', 1) for line in (root / '.env').read_text().splitlines() if '=' in line)
opener = urllib.request.build_opener(urllib.request.ProxyHandler({})); checks = []
def request(path, body=None, binary=False):
    r = urllib.request.Request('http://127.0.0.1:3001' + path, data=json.dumps(body).encode() if body is not None else None, headers={'Authorization': 'Bearer ' + env['SUSLIDE_EDITOR_TOKEN'], 'Content-Type': 'application/json'})
    data = opener.open(r, timeout=15).read(); return data if binary else json.loads(data)
deck = request('/api/decks', {'title': '页面版式与占位符验收'}); deck_id, slide_id = deck['id'], deck['slides'][0]['id']
style = {'fill': '#E7EEFF', 'stroke': '#4F6FE8', 'strokeWidth': 0, 'color': '#17213B', 'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 24, 'bold': False, 'align': 'left', 'opacity': 1}
def element(id, name, kind, text, x, y, w, h, **kw): return {'id': id, 'name': name, 'type': kind, 'text': text, 'geometry': {'x': x, 'y': y, 'width': w, 'height': h, 'rotation': 0}, 'style': {**style, **kw.pop('style', {})}, **kw}
paragraphs = [{'runs': [{'text': '保留原有文字与'}, {'text': '局部红色', 'style': {'color': '#FF0000'}}]}]
elements = [element('layout_title', '旧标题', 'text', '内容保持，版式可以变。', 160, 80, 900, 100, style={'bold': True, 'fontSizePt': 36}), element('layout_body', '旧正文', 'text', '保留原有文字与局部红色', 170, 210, 900, 350, paragraphs=paragraphs), element('custom_shape', '自定义色块', 'rect', '', 1050, 600, 100, 40, style={'fill': '#C5532F'})]
request('/api/decks/' + deck_id + '/operations', {'idempotencyKey': 'layout_fixture', 'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': 1}], 'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': e} for e in elements]})
def current(): return request('/api/decks/' + deck_id)
def page(): return current()['slides'][0]
def obj(id): return next(e for e in page()['elements'] if e['id'] == id)
def passed(label): checks.append(label); print('PASS:', label, flush=True)
def until(predicate, label):
    end = time.time() + 15
    while time.time() < end:
        if predicate(): expect(p.locator('.save-state')).to_contain_text('已保存'); passed(label); return
        p.wait_for_timeout(100)
    p.screenshot(path=str(root / '.local/layouts-failure.png'), full_page=True); print('Pending layout edits:', pending_edits(p), flush=True); raise AssertionError(label)
with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    context = editor_context(browser,viewport={'width': 1440, 'height': 1000}); context.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p = context.new_page(); errors = []; p.on('pageerror', lambda e: errors.append(str(e))); p.goto('http://localhost:5173', wait_until='networkidle')
    def open_layout():
        p.get_by_role('tab', name='开始', exact=True).click(); p.get_by_role('button', name='更改版式', exact=True).first.click(); return p.get_by_role('dialog', name='更改页面版式', exact=True)
    def choose(name): p.locator('.layer-row').filter(has_text=name).first.click()
    revision = current()['revision']; d = open_layout(); d.get_by_role('button', name='版式标题与正文', exact=True).click(); d.get_by_label('标题绑定', exact=True).select_option('layout_title'); d.get_by_label('正文绑定', exact=True).select_option('layout_body'); d.press('Escape'); assert current()['revision'] == revision; passed('版式预览/取消不修改正式稿')
    before_custom = obj('custom_shape'); d = open_layout(); d.get_by_role('button', name='版式标题与正文', exact=True).click(); d.get_by_label('标题绑定', exact=True).select_option('layout_title'); d.get_by_label('正文绑定', exact=True).select_option('layout_body'); d.get_by_role('button', name='应用页面版式', exact=True).click()
    until(lambda: page().get('layout', {}).get('type') == 'content', '绑定已有文字并应用标题正文版式')
    assert page()['layout']['slots'] == {'title': 'layout_title', 'body': 'layout_body'} and current()['revision'] == revision + 1
    assert obj('layout_title')['geometry']['x'] == 90 and obj('layout_body')['geometry']['width'] == 1090 and obj('layout_body')['paragraphs'] == paragraphs and obj('custom_shape') == before_custom
    passed('一次改版保留原有 ID、文字、局部格式和自定义对象')
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: not page().get('layout') and obj('layout_title')['geometry']['x'] == 160, '一次撤销恢复原始自由排版')
    p.get_by_role('button', name='重做', exact=True).click(); until(lambda: page().get('layout', {}).get('type') == 'content', '重做恢复占位符绑定与排版')
    choose('旧标题'); expect(p.locator('.property-panel .tiny-label').first).to_contain_text('标题占位符'); passed('对象属性明确显示占位符角色')
    p.get_by_role('tab', name='插入', exact=True).click(); p.get_by_role('button', name='标题页', exact=True).click(); until(lambda: len(current()['slides']) == 2, '新建标题页具有真实的空占位符')
    fresh = current()['slides'][1]; assert fresh['layout']['type'] == 'title' and all(not e['text'] for e in fresh['elements'])
    png = request('/api/decks/' + deck_id + '/slides/' + fresh['id'] + '/preview', binary=True)
    count = p.evaluate('''data=>new Promise(resolve=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);const v=x.getImageData(0,0,c.width,c.height).data;let n=0;for(let j=0;j<v.length;j+=4)if(v[j]<250||v[j+1]<250||v[j+2]<250)n++;resolve(n)};i.src='data:image/png;base64,'+data;})''', base64.b64encode(png).decode())
    assert count == 0; passed('编辑提示不进入正式服务端预览')
    box = p.locator('.slide-paper').bounding_box(); scale = box['width'] / 1280; p.mouse.dblclick(box['x'] + 640 * scale, box['y'] + 265 * scale)
    editor = p.get_by_label('画布文字编辑', exact=True); expect(editor).to_be_visible(); editor.fill('空占位符可以直接填写'); editor.press('Control+Enter')
    until(lambda: current()['slides'][1]['elements'][0]['text'] == '空占位符可以直接填写', '双击编辑空占位符，保存真实文字')
    p.get_by_role('button', name='删除页面', exact=True).click(); until(lambda: len(current()['slides']) == 1, '删除独立测试标题页')
    d = open_layout(); d.get_by_role('button', name='版式双栏内容', exact=True).click(); d.get_by_role('button', name='应用页面版式', exact=True).click(); until(lambda: page()['layout']['type'] == 'columns', '已有页面切换双栏并补齐右栏占位符')
    right_id = page()['layout']['slots']['body2']; assert obj('layout_body')['geometry']['width'] == 510 and len(page()['elements']) == 4
    choose('右栏正文'); p.get_by_label('文字内容', exact=True).fill('右栏内容需要完整保留'); p.get_by_label('文字内容', exact=True).press('Tab'); until(lambda: obj(right_id)['text'] == '右栏内容需要完整保留', '填写新右栏正文')
    d = open_layout(); d.get_by_role('button', name='版式标题与正文', exact=True).click(); expect(d.get_by_text('1 个原占位符将保留为普通文本框。', exact=True)).to_be_visible(); d.get_by_role('button', name='应用页面版式', exact=True).click(); until(lambda: page()['layout']['type'] == 'content', '减少栏数时保留多余内容为普通文本框')
    assert obj(right_id)['text'] == '右栏内容需要完整保留' and right_id not in page()['layout']['slots'].values()
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: page()['layout']['type'] == 'columns' and page()['layout']['slots']['body2'] == right_id, '撤销后右栏重新成为占位符')
    choose('旧标题'); p.get_by_label('对象x', exact=True).fill('400'); p.get_by_label('对象x', exact=True).press('Tab'); until(lambda: obj('layout_title')['geometry']['x'] == 400, '占位符仍可手工移动')
    p.get_by_label('字号', exact=True).fill('60'); p.get_by_label('字号', exact=True).press('Tab'); until(lambda: obj('layout_title')['style']['fontSizePt'] == 60, '占位符仍可手工调整字号')
    p.get_by_role('button', name='重置版式', exact=True).click(); until(lambda: obj('layout_title')['geometry']['x'] == 90 and obj('layout_title')['style']['fontSizePt'] == 34, '重置版式恢复位置与字号而不改文字')
    assert obj('layout_title')['text'] == '内容保持，版式可以变。' and obj('layout_body')['paragraphs'] == paragraphs
    held_undo = []
    p.route('**/api/decks/' + deck_id + '/undo/*', lambda route: held_undo.append(route))
    p.get_by_role('button', name='撤销', exact=True).click(); expect(p.get_by_label('对象x', exact=True)).to_be_disabled(); expect(p.locator('.save-state')).to_contain_text('保存中')
    assert len(held_undo) == 1; passed('撤销请求未确认时属性暂不可编辑，保存状态真实显示处理中')
    held_undo[0].continue_(); p.unroute('**/api/decks/' + deck_id + '/undo/*')
    until(lambda: obj('layout_title')['geometry']['x'] == 400 and obj('layout_title')['style']['fontSizePt'] == 60, '重置版式可一次撤销')
    p.get_by_role('button', name='锁定旧标题', exact=True).click(); until(lambda: obj('layout_title').get('locked'), '锁定占位符')
    d = open_layout(); d.get_by_role('button', name='版式标题与正文', exact=True).click(); expect(d.get_by_role('alert')).to_be_visible(); expect(d.get_by_role('button', name='应用页面版式', exact=True)).to_be_disabled(); d.get_by_role('button', name='取消', exact=True).click(); passed('版式预览明确阻止修改锁定的占位符')
    p.get_by_role('button', name='解锁旧标题', exact=True).click(); until(lambda: not obj('layout_title').get('locked'), '解锁恢复版式编辑')
    choose('旧标题'); p.get_by_role('button', name='转为普通文本框', exact=True).click(); until(lambda: 'title' not in page()['layout']['slots'], '占位符可转为普通文本框')
    p.locator('.layer-row').filter(has_text='自定义色块').first.click(modifiers=['Shift']); p.keyboard.press('Control+g'); until(lambda: len(page().get('groups', [])) == 1, '普通文本框可以与图形组合')
    p.keyboard.press('Control+Shift+g'); until(lambda: not page().get('groups'), '解组后可以重新绑定标题')
    held_group = []; start_revision = current()['revision']
    def hold_group(route):
        if any(op['type'] == 'groupElements' for op in route.request.post_data_json['ops']) and not held_group: held_group.append(route)
        else: route.continue_()
    p.route('**/api/decks/' + deck_id + '/operations', hold_group)
    p.keyboard.press('Control+g'); expect(p.locator('.save-state')).to_contain_text('保存中'); p.keyboard.press('Control+Shift+g')
    assert len(held_group) == 1; held_group[0].continue_()
    until(lambda: current()['revision'] >= start_revision + 2 and not page().get('groups'), '快速组合后解组会等待前一步确认，两个命令都生效')
    p.unroute('**/api/decks/' + deck_id + '/operations')
    d = open_layout(); d.get_by_label('标题绑定', exact=True).select_option('layout_title'); d.get_by_role('button', name='应用页面版式', exact=True).click(); until(lambda: page()['layout']['slots'].get('title') == 'layout_title', '重新采用现有文本框作为标题占位符')
    choose('旧标题'); p.keyboard.press('Delete'); until(lambda: not any(e['id'] == 'layout_title' for e in page()['elements']), '删除时自动解除占位符绑定')
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: page()['layout']['slots'].get('title') == 'layout_title' and obj('layout_title')['text'] == '内容保持，版式可以变。', '一次撤销删除恢复内容与角色')
    p.get_by_role('button', name='复制页面', exact=True).click(); until(lambda: len(current()['slides']) == 2, '复制页面保留占位符关系')
    copied = current()['slides'][1]; assert copied['layout']['type'] == 'columns' and set(copied['layout']['slots'].values()).issubset({e['id'] for e in copied['elements']}) and not set(copied['layout']['slots'].values()).intersection(page()['layout']['slots'].values())
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: len(current()['slides']) == 1, '一次撤销页面副本')
    p.reload(wait_until='networkidle'); choose('旧标题'); expect(p.locator('.property-panel .tiny-label').first).to_contain_text('标题占位符'); passed('刷新后角色与版式保持')
    probe = r'''
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const deckId=process.argv[1],client=new Client({name:'layout-probe',version:'0.1.0'});await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));
async function tool(name,args){const r=await client.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(c=>c.type==='text').text);}
try{const r=await tool('presentation_inspect',{deckId}),s=r.slides[0];if(!s.layoutDependencies||!r.layoutSlots.columns)throw new Error('Missing layout metadata');const p=await tool('proposal_create',{deckId,title:'Agent 调整标题正文版式',idempotencyKey:`layout_${crypto.randomUUID()}`,readSet:s.layoutDependencies,ops:[{type:'applyLayout',slideId:s.id,layout:{type:'content',slots:{title:s.layout.slots.title,body:s.layout.slots.body}}}]});const v=await client.callTool({name:'slide_preview',arguments:{deckId,slideId:s.id,proposalId:p.proposalId}});if(v.isError||!v.content.some(c=>c.type==='image'))throw new Error('Missing layout preview');}finally{await client.close();}
'''
    def mcp():
        r = subprocess.run(['node', '--env-file=.env', '--input-type=module', '--eval', probe, deck_id], cwd=root, capture_output=True, text=True, timeout=30); assert r.returncode == 0, r.stderr
    p.get_by_role('button', name='Agent 工作区', exact=True).click(); enable_draft_follow(p); mcp(); expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible(); assert page()['layout']['type'] == 'columns'
    expect(p.get_by_role('button', name='更改版式', exact=True).first).to_be_disabled(); p.get_by_role('button', name='应用修改', exact=True).click(); until(lambda: page()['layout']['type'] == 'content', 'MCP 版式提案实时预览并经人工批准')
    enable_draft_follow(p); mcp(); expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible()
    second = editor_context(browser,viewport={'width': 1440, 'height': 1000}); second.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')'); p2 = second.new_page(); p2.goto('http://localhost:5173', wait_until='networkidle'); p2.locator('.layer-row').filter(has_text='自定义色块').first.click(); p2.get_by_label('对象x', exact=True).fill('1000'); p2.get_by_label('对象x', exact=True).press('Tab')
    until(lambda: obj('custom_shape')['geometry']['x'] == 1000, '另一会话修改页面中的自定义内容')
    p.get_by_role('button', name='应用修改', exact=True).click(); expect(p.get_by_text('内容冲突', exact=True)).to_be_visible(); assert obj('custom_shape')['geometry']['x'] == 1000; passed('页面变化后旧版式提案被拒绝')
    p.get_by_role('button', name='返回正式稿', exact=True).click()
    p.get_by_role('button', name='属性', exact=True).click()
    with p.expect_download() as download: p.get_by_role('button', name='导出 PPTX', exact=True).click()
    destination = root / '.local/layouts-browser.pptx'; download.value.save_as(str(destination))
    with zipfile.ZipFile(destination) as package:
        ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main', 'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}; xml = ET.fromstring(package.read('ppt/slides/slide1.xml')); assert len(xml.findall('.//p:ph', ns)) == 2
        assert b'slideLayout3.xml' in package.read('ppt/slides/_rels/slide1.xml.rels'); assert '右栏内容需要完整保留' in ''.join(e.text or '' for e in xml.findall('.//a:t', ns)); assert not any('双击添加' in (e.text or '') for e in xml.findall('.//a:t', ns))
    passed('网页导出包含原生版式/占位符，普通文本和局部格式仍保留')
    p.screenshot(path=str(root / '.local/layouts-editor.png'), full_page=True); p.set_viewport_size({'width': 1280, 'height': 800}); assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'); passed('紧凑窗口无整页横向溢出')
    assert not errors, errors; browser.close()
(root / '.local/layouts-check.json').write_text(json.dumps({'checks': checks, 'deckId': deck_id}, ensure_ascii=False, indent=2) + '\n')
print('Layout browser checks complete:', len(checks), flush=True)
