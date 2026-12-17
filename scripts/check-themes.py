from browser_session import editor_context, enable_draft_follow, pending_edits
"""Real theme dialog, cross-slide updates, overrides, inheritance, MCP review and native package."""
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
opener = urllib.request.build_opener(urllib.request.ProxyHandler({})); checks = []
def request(path, body=None):
    r = urllib.request.Request('http://127.0.0.1:3001' + path, data=json.dumps(body).encode() if body is not None else None, headers={'Authorization': 'Bearer ' + env['SUSLIDE_EDITOR_TOKEN'], 'Content-Type': 'application/json'})
    return json.loads(opener.open(r, timeout=15).read())
deck = request('/api/decks', {'title': '整稿主题验收'}); deck_id, slide_id = deck['id'], deck['slides'][0]['id']
style = {'fill': '#E7EEFF', 'stroke': '#4F6FE8', 'strokeWidth': 0, 'color': '#17213B', 'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 24, 'bold': False, 'align': 'left', 'opacity': 1}
def element(id, kind, x, y, w, h, **kw):
    return {'id': id, 'name': id, 'type': kind, 'text': kw.pop('text', ''), 'geometry': {'x': x, 'y': y, 'width': w, 'height': h, 'rotation': 0}, 'style': {**style, **kw.pop('style', {})}, **kw}
elements = [element('标题', 'text', 80, 70, 1000, 90, text='让整套演示保持一致', style={'bold': True, 'fontSizePt': 36}), element('正文', 'text', 80, 175, 1000, 80, text='主题正文与局部强调', paragraphs=[{'runs': [{'text': '主题正文与'}, {'text': '局部强调', 'style': {'color': '#FF0000'}}]}]), element('主题色块', 'rect', 100, 350, 240, 180), element('自定义色块', 'rect', 520, 350, 240, 180, style={'fill': '#A80012'}), element('锁定色块', 'rect', 900, 350, 240, 180, locked=True)]
# Stable IDs are ASCII, names remain Chinese.
for i, e in enumerate(elements): e['id'] = 'theme_object_' + str(i)
request('/api/decks/' + deck_id + '/operations', {'idempotencyKey': 'theme_fixture', 'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': 1}, {'targetId': deck_id, 'field': 'slides', 'version': 1}], 'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': e} for e in elements] + [{'type': 'addSlide', 'slideId': 'second', 'name': '第二页'}]})
def current(): return request('/api/decks/' + deck_id)
def obj(name): return next(e for e in current()['slides'][0]['elements'] if e['name'] == name)
def passed(label): checks.append(label); print('PASS:', label, flush=True)
def until(predicate, label):
    end = time.time() + 15
    while time.time() < end:
        if predicate():
            try: expect(p.locator('.save-state')).to_contain_text('已保存')
            except Exception:
                p.screenshot(path=str(root / '.local/theme-failure.png'), full_page=True)
                print('Pending theme test edits:', pending_edits(p), flush=True)
                raise
            passed(label); return
        time.sleep(.1)
    p.screenshot(path=str(root / '.local/theme-failure.png'), full_page=True); raise AssertionError(label)
with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    context = editor_context(browser,viewport={'width': 1440, 'height': 1000}); context.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p = context.new_page(); errors = []; p.on('pageerror', lambda e: errors.append(str(e))); p.goto('http://localhost:5173', wait_until='networkidle')
    def open_theme():
        p.get_by_role('tab', name='设计', exact=True).click(); p.get_by_role('button', name='整稿主题', exact=True).click(); return p.get_by_role('dialog', name='整稿主题', exact=True)
    d = open_theme(); revision = current()['revision']; d.get_by_role('button', name='主题午夜蓝', exact=True).click(); d.get_by_role('button', name='取消', exact=True).click(); assert current()['revision'] == revision; passed('主题预览和取消不修改正式稿')
    d = open_theme(); d.get_by_role('button', name='主题午夜蓝', exact=True).click(); d.get_by_label('主题标题字体', exact=True).fill('Arial'); d.get_by_role('button', name='应用整稿主题', exact=True).click()
    until(lambda: current().get('theme', {}).get('name') == '午夜蓝', '一次应用整稿主题')
    assert current()['revision'] == revision + 1 and all(s['background'] == '#19243B' for s in current()['slides'])
    assert obj('标题')['style']['color'] == '#F5F7FC' and obj('标题')['style']['fontFamily'] == 'Arial'; assert obj('正文')['style']['color'] == '#B6C4DE'
    assert obj('正文')['paragraphs'] == elements[1]['paragraphs'] and obj('自定义色块')['style']['fill'] == '#A80012' and obj('锁定色块')['style']['fill'] == '#E7EEFF'
    passed('整稿背景/字体/颜色更新，手工覆盖、局部红字和锁定对象保留')
    def pixel(x, y, color):
        p.wait_for_function('''({x,y,color})=>{const c=document.querySelector('.slide-paper canvas'),s=c.width/1280,v=c.getContext('2d').getImageData(Math.round(x*s),Math.round(y*s),1,1).data;return color.every((n,i)=>Math.abs(v[i]-n)<=2);}''', arg={'x': x, 'y': y, 'color': color})
    pixel(20, 20, [25, 36, 59]); pixel(200, 400, [52, 74, 113]); pixel(600, 400, [168, 0, 18]); pixel(1000, 400, [231, 238, 255]); passed('主题在真实画布中按预期绘制像素')
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: not current().get('theme') and obj('标题')['style']['fontFamily'] == 'Noto Sans CJK SC', '一次撤销恢复整稿原样')
    p.get_by_role('button', name='重做', exact=True).click(); until(lambda: current().get('theme', {}).get('name') == '午夜蓝', '重做恢复整稿主题')
    p.get_by_role('tab', name='插入', exact=True).click(); p.get_by_role('button', name='标题与正文', exact=True).click()
    until(lambda: len(current()['slides']) == 3, '新建版式继承当前主题')
    new_slide = current()['slides'][1]; assert new_slide['background'] == '#19243B' and new_slide['elements'][0]['style']['fontFamily'] == 'Arial' and new_slide['elements'][1]['style']['color'] == '#B6C4DE'
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: len(current()['slides']) == 2, '撤销新建主题页面')
    p.get_by_role('button', name='选择第 1 页', exact=True).click(); p.get_by_role('tab', name='插入', exact=True).click(); p.get_by_role('button', name='文本', exact=True).click()
    until(lambda: len(current()['slides'][0]['elements']) == 6, '插入文本继承正文字体与颜色')
    text = next(e for e in current()['slides'][0]['elements'] if e['name'] == '文本框'); assert text['style']['color'] == '#B6C4DE' and text['style']['theme']['color'] == 'text'
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: len(current()['slides'][0]['elements']) == 5, '撤销主题文本')
    p.locator('.layer-row').filter(has_text='主题色块').first.click(); p.get_by_label('填充颜色', exact=True).fill('#123456'); until(lambda: obj('主题色块')['style']['fill'].upper() == '#123456', '手工颜色解除对应主题绑定')
    p.get_by_role('button', name='选择第 2 页', exact=True).click(); p.get_by_label('页面背景颜色', exact=True).fill('#203040'); until(lambda: current()['slides'][1].get('themeBackground') is False, '手工背景选择也解除主题继承')
    d = open_theme(); d.get_by_role('button', name='主题森林绿', exact=True).click(); d.get_by_role('button', name='应用整稿主题', exact=True).click(); until(lambda: current()['theme']['name'] == '森林绿', '第二次切换整稿主题')
    assert obj('主题色块')['style']['fill'].upper() == '#123456' and current()['slides'][1]['background'].upper() == '#203040' and current()['slides'][0]['background'] == '#F1F7F4'; passed('后续主题切换仍保留手工颜色与页面背景')
    p.get_by_role('button', name='使用主题背景', exact=True).click(); until(lambda: current()['slides'][1]['background'] == '#F1F7F4' and current()['slides'][1]['themeBackground'], '当前页可恢复主题背景')
    p.get_by_role('button', name='选择第 1 页', exact=True).click(); p.locator('.layer-row').filter(has_text='主题色块').first.click(); p.get_by_role('button', name='恢复主题样式', exact=True).click(); until(lambda: obj('主题色块')['style']['fill'] == '#D9EAE1', '对象可重新采用主题样式')
    p.reload(wait_until='networkidle'); d = open_theme(); expect(d.get_by_label('主题名称', exact=True)).to_have_value('森林绿'); d.press('Escape'); passed('刷新恢复主题和绑定关系')
    probe = r'''
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';import {themes} from '@suslide/document';
const deckId=process.argv[1],client=new Client({name:'theme-probe',version:'0.1.0'});await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));
async function tool(name,args){const r=await client.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(c=>c.type==='text').text);}
try{const r=await tool('presentation_inspect',{deckId});if(r.themeDependency.field!=='all')throw new Error('Missing deck theme baseline');const p=await tool('proposal_create',{deckId,title:'Agent 统一应用暖纸主题',idempotencyKey:`theme_${crypto.randomUUID()}`,readSet:[r.themeDependency],ops:[{type:'setTheme',theme:themes[1]}]});const v=await client.callTool({name:'slide_preview',arguments:{deckId,slideId:r.slides[0].id,proposalId:p.proposalId}});if(v.isError||!v.content.some(c=>c.type==='image'))throw new Error('Missing preview');}finally{await client.close();}
'''
    def mcp():
        r = subprocess.run(['node', '--env-file=.env', '--import', 'tsx', '--input-type=module', '--eval', probe, deck_id], cwd=root, capture_output=True, text=True, timeout=30); assert r.returncode == 0, r.stderr
    p.get_by_role('button', name='Agent 工作区', exact=True).click(); enable_draft_follow(p); mcp(); expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible(); assert current()['theme']['name'] == '森林绿'
    p.get_by_role('tab', name='设计', exact=True).click(); expect(p.get_by_role('button', name='整稿主题', exact=True)).to_be_disabled(); p.get_by_role('button', name='应用修改', exact=True).click(); until(lambda: current()['theme']['name'] == '暖纸色', 'MCP 整稿主题实时预览并经人工批准')
    enable_draft_follow(p); mcp(); expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible()
    second = editor_context(browser,viewport={'width': 1440, 'height': 1000}); second.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')'); p2 = second.new_page(); p2.goto('http://localhost:5173', wait_until='networkidle'); p2.locator('.layer-row').filter(has_text='主题色块').first.click(); p2.get_by_label('对象x', exact=True).fill('130'); p2.get_by_label('对象x', exact=True).press('Tab')
    until(lambda: obj('主题色块')['geometry']['x'] == 130, '另一会话在主题提案等待期间移动对象')
    p.get_by_role('button', name='应用修改', exact=True).click(); expect(p.get_by_text('内容冲突', exact=True)).to_be_visible(); assert obj('主题色块')['geometry']['x'] == 130; passed('旧整稿主题提案不会覆盖更新后的文稿')
    p.get_by_role('button', name='返回正式稿', exact=True).click()
    p.get_by_role('button', name='属性', exact=True).click()
    with p.expect_download() as download: p.get_by_role('button', name='导出 PPTX', exact=True).click()
    destination = root / '.local/theme-browser.pptx'; download.value.save_as(str(destination))
    with zipfile.ZipFile(destination) as package:
        ns = {'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}; t = ET.fromstring(package.read('ppt/theme/theme1.xml')); assert t.find('.//a:accent1/a:srgbClr', ns).get('val') == 'C68D55'; assert b'schemeClr' in package.read('ppt/slides/slide1.xml')
    passed('网页导出包含原生调色板及主题色引用')
    p.screenshot(path=str(root / '.local/theme-editor.png'), full_page=True); assert not errors, errors; browser.close()
(root / '.local/themes-check.json').write_text(json.dumps({'checks': checks, 'deckId': deck_id}, ensure_ascii=False, indent=2) + '\n')
print('Theme browser checks complete:', len(checks), flush=True)
