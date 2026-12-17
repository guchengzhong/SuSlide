from browser_session import editor_context, enable_draft_follow
"""Whole-deck footer settings, real canvas pixels, ordering, persistence and MCP review."""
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
deck = request('/api/decks', {'title': '整稿页码与页脚验收'}); deck_id = deck['id']; first_id = deck['slides'][0]['id']
request('/api/decks/' + deck_id + '/operations', {'idempotencyKey': 'footer_pages', 'readSet': [{'targetId': deck_id, 'field': 'slides', 'version': 1}], 'ops': [{'type': 'addSlide', 'slideId': 'body', 'name': '正文'}, {'type': 'addSlide', 'slideId': 'appendix', 'name': '附录'}]})
def current(): return request('/api/decks/' + deck_id)
def passed(label): checks.append(label); print('PASS:', label, flush=True)
def until(predicate, label):
    end = time.time() + 15
    while time.time() < end:
        if predicate(): expect(p.locator('.save-state')).to_contain_text('已保存'); passed(label); return
        time.sleep(.1)
    p.screenshot(path=str(root / '.local/footer-failure.png'), full_page=True); raise AssertionError(label)
with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    context = editor_context(browser,viewport={'width': 1440, 'height': 1000}); context.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p = context.new_page(); errors = []; p.on('pageerror', lambda error: errors.append(str(error))); p.goto('http://localhost:5173', wait_until='networkidle')
    def open_dialog():
        p.get_by_role('tab', name='插入', exact=True).click(); p.get_by_role('button', name='页码与页脚', exact=True).click(); return p.get_by_role('dialog', name='页码与页脚', exact=True)
    revision = current()['revision']; d = open_dialog(); d.get_by_label('页脚文字', exact=True).fill('取消的草稿'); d.get_by_role('button', name='取消', exact=True).click(); assert current()['revision'] == revision
    d = open_dialog(); d.get_by_label('显示幻灯片页码', exact=True).check(); d.press('Escape'); assert current()['revision'] == revision
    passed('取消与 Escape 不保存页脚草稿')
    d = open_dialog(); d.get_by_label('页脚文字', exact=True).fill('SuSlide · 2026 项目计划'); d.get_by_label('显示幻灯片页码', exact=True).check(); d.get_by_role('button', name='全部应用', exact=True).click()
    until(lambda: current().get('footer', {}).get('showSlideNumber'), '统一保存整稿页码与页脚')
    def pixels(x, w):
        return p.evaluate('''({x,w})=>{const c=document.querySelector('.slide-paper canvas'),s=c.width/1280;return [...c.getContext('2d').getImageData(Math.round(x*s),Math.round(674*s),Math.round(w*s),Math.round(30*s)).data];}''', {'x': x, 'w': w})
    def has_text(values): return any(values[i] < 220 for i in range(0, len(values), 4))
    assert not has_text(pixels(80, 1120)); passed('首页按默认设置隐藏页码与页脚')
    p.get_by_role('button', name='选择第 2 页', exact=True).click(); p.wait_for_timeout(200)
    assert has_text(pixels(80, 1000)) and has_text(pixels(1120, 80)); two_pixels = pixels(1120, 80); passed('正文画布实际绘制文字和页码 2')
    assert all(not s['elements'] for s in current()['slides']); passed('派生页脚不混入正文对象或选择面板')
    d = open_dialog(); d.get_by_label('在首页显示', exact=True).check(); d.get_by_label('页脚颜色', exact=True).fill('#c5532f'); d.get_by_role('button', name='全部应用', exact=True).click()
    until(lambda: current()['footer']['showOnFirstSlide'] and current()['footer']['color'].upper() == '#C5532F', '设置首页显示和页脚颜色')
    p.get_by_role('button', name='选择第 1 页', exact=True).click(); p.wait_for_timeout(150); assert has_text(pixels(1120, 80)); passed('开启后首页显示页码 1')
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: not current()['footer']['showOnFirstSlide'], '撤销独立页脚配置')
    p.get_by_role('button', name='选择第 3 页', exact=True).click(); p.get_by_role('button', name='上移页面', exact=True).click()
    until(lambda: current()['slides'][1]['id'] == 'appendix', '附录上移后仍是当前页面')
    p.wait_for_timeout(150); assert pixels(1120, 80) == two_pixels; passed('页码按新页序实时从 3 更新为 2')
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: current()['slides'][2]['id'] == 'appendix', '撤销页序恢复编号')
    d = open_dialog(); d.get_by_label('页脚文字', exact=True).fill('测' * 200); d.get_by_label('页脚字号', exact=True).fill('24'); revision = current()['revision']; d.get_by_role('button', name='全部应用', exact=True).click()
    expect(d.get_by_role('alert')).to_be_visible(); assert current()['revision'] == revision; d.get_by_role('button', name='取消', exact=True).click(); passed('过长页脚明确提示并拒绝溢出保存')
    p.reload(wait_until='networkidle'); d = open_dialog(); expect(d.get_by_label('页脚文字', exact=True)).to_have_value('SuSlide · 2026 项目计划'); d.get_by_role('button', name='取消', exact=True).click(); passed('刷新恢复整稿页脚配置')
    probe = r'''
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const deckId=process.argv[1],client=new Client({name:'footer-probe',version:'0.1.0'});await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));
async function tool(name,args){const r=await client.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(c=>c.type==='text').text);}
try{const r=await tool('presentation_inspect',{deckId});const p=await tool('proposal_create',{deckId,title:'Agent 统一调整页脚',idempotencyKey:`footer_${crypto.randomUUID()}`,readSet:[r.footerDependency],ops:[{type:'setFooter',footer:{...r.footer,text:'Agent 修改后的页脚'}}]});const v=await client.callTool({name:'slide_preview',arguments:{deckId,slideId:r.slides[1].id,proposalId:p.proposalId}});if(v.isError||!v.content.some(c=>c.type==='image'))throw new Error('Preview missing');}finally{await client.close();}
'''
    def mcp():
        r = subprocess.run(['node', '--env-file=.env', '--input-type=module', '--eval', probe, deck_id], cwd=root, capture_output=True, text=True, timeout=30); assert r.returncode == 0, r.stderr
    p.get_by_role('button', name='Agent 工作区', exact=True).click(); enable_draft_follow(p); mcp()
    expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible(); assert current()['footer']['text'] == 'SuSlide · 2026 项目计划'
    expect(p.get_by_role('button', name='页码与页脚', exact=True)).to_be_disabled(); passed('Agent 页脚草稿实时预览，批准前正式稿与配置受保护')
    p.get_by_role('button', name='应用修改', exact=True).click(); until(lambda: current()['footer']['text'] == 'Agent 修改后的页脚', '人工批准 MCP 页脚提案')
    enable_draft_follow(p); mcp(); expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible()
    second = editor_context(browser,viewport={'width': 1440, 'height': 1000}); second.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')'); p2 = second.new_page(); p2.goto('http://localhost:5173', wait_until='networkidle')
    p2.get_by_role('tab', name='插入', exact=True).click(); p2.get_by_role('button', name='页码与页脚', exact=True).click(); d2 = p2.get_by_role('dialog', name='页码与页脚', exact=True); d2.get_by_label('页脚文字', exact=True).fill('人工新页脚'); d2.get_by_role('button', name='全部应用', exact=True).click()
    until(lambda: current()['footer']['text'] == '人工新页脚', '另一会话更新页脚配置')
    p.get_by_role('button', name='应用修改', exact=True).click(); expect(p.get_by_text('内容冲突', exact=True)).to_be_visible(); assert current()['footer']['text'] == '人工新页脚'; passed('旧 Agent 页脚提案不覆盖人工新设置')
    p.get_by_role('button', name='返回正式稿', exact=True).click()
    p.get_by_role('button', name='属性', exact=True).click(); p.get_by_role('button', name='选择第 2 页', exact=True).click()
    with p.expect_download() as download: p.get_by_role('button', name='导出 PPTX', exact=True).click()
    destination = root / '.local/footer-browser.pptx'; download.value.save_as(str(destination))
    with zipfile.ZipFile(destination) as package:
        ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main', 'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}
        first = ET.fromstring(package.read('ppt/slides/slide1.xml')); body = ET.fromstring(package.read('ppt/slides/slide2.xml'))
        assert not first.findall('.//a:fld', ns); assert body.find('.//a:fld', ns).get('type') == 'slidenum'; assert body.find('.//a:fld/a:t', ns).text == '2'; assert '人工新页脚' in ''.join(e.text or '' for e in body.findall('.//a:t', ns))
    passed('网页导出保留可编辑页脚及原生页码字段')
    p.screenshot(path=str(root / '.local/footer-editor.png'), full_page=True)
    p.get_by_role('button', name='演示', exact=True).click(); expect(p.locator('.presentation-overlay')).to_be_visible(); p.keyboard.press('Escape'); passed('演示模式正常显示并可退出')
    assert not errors, errors; browser.close()
(root / '.local/footers-check.json').write_text(json.dumps({'checks': checks, 'deckId': deck_id}, ensure_ascii=False, indent=2) + '\n')
print('Footer browser checks complete:', len(checks), flush=True)
