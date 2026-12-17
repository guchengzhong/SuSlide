from browser_session import editor_context
"""Real DOM selection, local text formatting, paragraphs, review, and native export."""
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
deck = request('/api/decks', {'title': '局部文字与段落验收'})
deck_id, slide_id = deck['id'], deck['slides'][0]['id']
ids = ['rich_' + uuid.uuid4().hex[:12] for _ in range(2)]
objects = []
for i, (name, text, y, h) in enumerate([('富文本标题', '通用 PPT 编辑器', 90, 140), ('段落正文', '第一个要点\n第二个要点\n第三个要点', 300, 300)]):
    objects.append({'id': ids[i], 'type': 'text', 'name': name, 'text': text,
        'geometry': {'x': 100, 'y': y, 'width': 1000, 'height': h, 'rotation': 0},
        'style': {'fill': '#FFFFFF', 'stroke': '#C5532F', 'strokeWidth': 0, 'color': '#17213B', 'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 28 if i == 0 else 24, 'bold': False, 'align': 'left', 'opacity': 1}})
request('/api/decks/' + deck_id + '/operations', {'idempotencyKey': 'seed_rich', 'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': 1}],
    'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': value} for value in objects]})
def current(): return request('/api/decks/' + deck_id)
def element(id): return next(e for e in current()['slides'][0]['elements'] if e['id'] == id)
def passed(label):
    checks.append(label); print('PASS:', label, flush=True)
def until(predicate, label):
    end = time.time() + 15
    while time.time() < end:
        if predicate():
            expect(p.locator('.save-state')).to_contain_text('已保存'); passed(label); return
        time.sleep(.1)
    p.screenshot(path=str(root / '.local/rich-text-failure.png'), full_page=True)
    raise AssertionError(label)
def styles_for(id, needle):
    value = element(id); chars = []
    for i, paragraph in enumerate(value.get('paragraphs', [{'runs': [{'text': value['text']}]}])):
        if i: chars.append(('\n', value['style']))
        for run in paragraph['runs']:
            chars += [(char, {**value['style'], **run.get('style', {})}) for char in run['text']]
    start = ''.join(c for c, _ in chars).index(needle)
    return [style for _, style in chars[start:start + len(needle)]]

with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    context = editor_context(browser,viewport={'width': 1440, 'height': 1000})
    context.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p = context.new_page(); errors = []
    p.on('pageerror', lambda error: errors.append(str(error)))
    p.goto('http://localhost:5173', wait_until='networkidle')

    def edit(name):
        p.get_by_role('button', name=name, exact=True).click(); p.get_by_role('button', name='在画布中编辑', exact=True).click()
        expect(p.get_by_label('画布文字编辑')).to_be_visible()
    def select(needle):
        p.get_by_label('画布文字编辑').evaluate('''(root,needle)=>{
          root.focus();const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);const nodes=[];let node,text='';
          while(node=walker.nextNode()){nodes.push({node,start:text.length});text+=node.textContent;}
          const start=text.indexOf(needle);if(start<0)throw new Error('Selection text missing: '+text);
          const end=start+needle.length,first=nodes.find(x=>start>=x.start&&start<x.start+x.node.length),last=nodes.find(x=>end>x.start&&end<=x.start+x.node.length);
          const range=document.createRange();range.setStart(first.node,start-first.start);range.setEnd(last.node,end-last.start);
          const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);document.dispatchEvent(new Event('selectionchange'));
        }''', needle)
    edit('富文本标题'); select('PPT')
    p.get_by_role('button', name='加粗', exact=True).click()
    expect(p.get_by_role('button', name='加粗', exact=True)).to_have_attribute('aria-pressed', 'true')
    p.get_by_role('button', name='斜体', exact=True).click(); p.get_by_role('button', name='下划线', exact=True).click()
    p.get_by_label('功能区文字颜色').evaluate('''input=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'#c5532f');input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));}''')
    p.get_by_label('功能区字号').fill('36'); p.get_by_label('功能区字号').press('Tab')
    p.get_by_label('画布文字编辑').press('Control+Enter')
    until(lambda: bool(element(ids[0]).get('paragraphs')), '局部格式保存为结构化文字片段')
    assert element(ids[0])['text'] == '通用 PPT 编辑器'
    for style in styles_for(ids[0], 'PPT'):
        assert style['bold'] and style.get('italic') and style.get('underline'), style
        assert style['color'].upper() == '#C5532F' and abs(style['fontSizePt'] - 36) < .02, style
    assert not any(s['bold'] for s in styles_for(ids[0], '通用'))
    assert not any(s.get('italic') for s in styles_for(ids[0], '编辑器'))
    passed('选中文字独立保留粗体/斜体/下划线/颜色/字号，周围文字不变')
    p.keyboard.press('Escape')
    p.wait_for_function('''()=>{const c=document.querySelector('.slide-paper canvas');const a=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<a.length;i+=4)if(a[i]>150&&a[i+1]<130&&a[i+2]<100)n++;return n>20;}''')
    passed('真实画布呈现局部文字颜色')
    p.reload(wait_until='networkidle'); before = element(ids[0])['paragraphs']
    edit('富文本标题'); select('通用'); p.get_by_role('button', name='加粗', exact=True).click(); p.get_by_label('画布文字编辑').press('Control+Enter')
    until(lambda: all(s['bold'] for s in styles_for(ids[0], '通用')), '刷新后再次局部编辑保留其他文字片段')
    assert all(s['color'].upper() == '#C5532F' for s in styles_for(ids[0], 'PPT'))
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: element(ids[0])['paragraphs'] == before, '一次撤销恢复整次局部编辑及全部格式')
    edit('富文本标题'); select('通用'); p.get_by_role('button', name='加粗', exact=True).click(); p.get_by_label('画布文字编辑').press('Escape')
    assert element(ids[0])['paragraphs'] == before
    passed('Escape 放弃未提交的局部格式')
    edit('富文本标题'); select('PPT'); p.get_by_role('button', name='加粗', exact=True).click()
    expect(p.get_by_role('button', name='加粗', exact=True)).to_have_attribute('aria-pressed', 'false')
    p.get_by_role('button', name='撤销', exact=True).click()
    expect(p.get_by_role('button', name='加粗', exact=True)).to_have_attribute('aria-pressed', 'true')
    p.get_by_role('button', name='重做', exact=True).click()
    expect(p.get_by_role('button', name='加粗', exact=True)).to_have_attribute('aria-pressed', 'false')
    p.get_by_role('button', name='撤销', exact=True).click(); p.get_by_label('画布文字编辑').press('Control+Enter')
    assert element(ids[0])['paragraphs'] == before
    passed('编辑中的撤销/重做操作本地文字格式，不撤销其他正式操作')
    edit('富文本标题'); select('编辑器'); p.keyboard.insert_text('演示工具')
    with p.expect_download() as immediate:
        p.get_by_role('button', name='导出 PPTX', exact=True).click()
    temporary = root / '.local/rich-text-immediate-export.pptx'; immediate.value.save_as(str(temporary))
    with zipfile.ZipFile(temporary) as package:
        xml = ET.fromstring(package.read('ppt/slides/slide1.xml'))
        assert '演示工具' in ''.join(xml.itertext())
    assert '演示工具' in element(ids[0])['text']
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: element(ids[0])['paragraphs'] == before, '文字尚在编辑时直接导出会先保存当前改动')
    p.get_by_role('button', name='加粗', exact=True).click()
    until(lambda: element(ids[0])['style']['bold'], '退出编辑后可统一修改整个文本框格式')
    assert all(s['bold'] for s in styles_for(ids[0], '通用'))
    assert all(s['color'].upper() == '#C5532F' and s.get('underline') for s in styles_for(ids[0], 'PPT'))
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: element(ids[0])['paragraphs'] == before and not element(ids[0])['style']['bold'], '整框格式调整可一次撤销，其他局部样式保留')

    p.get_by_role('button', name='段落正文', exact=True).click()
    p.get_by_role('button', name='项目符号', exact=True).click()
    until(lambda: all(x.get('list') == 'bullet' for x in element(ids[1]).get('paragraphs', [])) and len(element(ids[1]).get('paragraphs', [])) == 3, '普通多行文本转换为原生项目符号段落')
    p.get_by_role('button', name='编号列表', exact=True).click()
    until(lambda: all(x.get('list') == 'number' for x in element(ids[1])['paragraphs']), '列表切换为编号')
    edit('段落正文'); p.get_by_label('画布文字编辑').press('Control+a'); p.get_by_role('button', name='编号列表', exact=True).click(); p.get_by_label('画布文字编辑').press('Control+Enter')
    until(lambda: len(element(ids[1])['paragraphs']) == 3 and all(not x.get('list') for x in element(ids[1])['paragraphs']), '画布选区可取消编号并保留全部段落')
    edit('段落正文'); p.get_by_label('画布文字编辑').press('Control+a'); p.get_by_role('button', name='编号列表', exact=True).click(); p.get_by_label('画布文字编辑').press('Control+Enter')
    until(lambda: len(element(ids[1])['paragraphs']) == 3 and all(x.get('list') == 'number' for x in element(ids[1])['paragraphs']), '画布选区可创建连续编号列表')
    edit('段落正文'); select('第二个要点'); p.get_by_role('button', name='增加缩进', exact=True).click()
    p.get_by_label('画布文字编辑').press('Control+Enter')
    until(lambda: element(ids[1])['paragraphs'][1].get('level') == 1, '选中段落可单独增加列表层级')
    assert element(ids[1])['paragraphs'][0].get('level', 0) == 0
    assert element(ids[1])['paragraphs'][2].get('level', 0) == 0
    edit('段落正文'); select('第二个要点'); p.get_by_role('button', name='文字居中', exact=True).click()
    p.get_by_label('功能区行距').select_option('1.5'); p.get_by_label('画布文字编辑').press('Control+Enter')
    until(lambda: element(ids[1])['paragraphs'][1].get('align') == 'center' and element(ids[1])['paragraphs'][1].get('lineHeight') == 1.5, '选中段落的对齐和行距独立保存')
    assert element(ids[1])['paragraphs'][0].get('lineHeight', 1.2) == 1.2
    assert element(ids[1])['paragraphs'][2].get('lineHeight', 1.2) == 1.2
    before_indent = element(ids[1])['paragraphs']
    p.get_by_role('button', name='编号列表', exact=True).click()
    until(lambda: all(not x.get('list') for x in element(ids[1])['paragraphs']), '切回普通段落保留原有文字格式')
    p.get_by_role('button', name='增加缩进', exact=True).click()
    until(lambda: all(x.get('indentPt') == 18 for x in element(ids[1])['paragraphs']), '普通段落可整体增加缩进')
    edit('段落正文'); select('第二个要点'); p.get_by_role('button', name='增加缩进', exact=True).click(); p.get_by_label('画布文字编辑').press('Control+Enter')
    until(lambda: element(ids[1])['paragraphs'][1].get('indentPt') == 36, '编辑中的局部缩进使用相同的逻辑单位')
    assert element(ids[1])['paragraphs'][0].get('indentPt') == 18
    assert element(ids[1])['paragraphs'][2].get('indentPt') == 18
    edit('段落正文'); select('第二个要点'); p.get_by_role('button', name='减少缩进', exact=True).click(); p.get_by_label('画布文字编辑').press('Control+Enter')
    until(lambda: element(ids[1])['paragraphs'][1].get('indentPt') == 18, '局部缩进可减少而不影响其他段落')
    for index in range(4):
        revision = current()['revision']; p.get_by_role('button', name='撤销', exact=True).click()
        until(lambda: current()['revision'] > revision, '撤销段落缩进操作 ' + str(index + 1))
        expect(p.get_by_role('button', name='撤销', exact=True)).to_be_enabled()
    assert element(ids[1])['paragraphs'] == before_indent
    p.get_by_label('文字垂直对齐').select_option('middle')
    until(lambda: element(ids[1])['style'].get('valign') == 'middle', '文本框垂直对齐持久化')
    p.get_by_label('对象height').fill('45'); p.get_by_label('对象height').press('Tab')
    until(lambda: element(ids[1])['geometry']['height'] == 45, '调整文本框触发溢出场景')
    expect(p.locator('.text-overflow-warning')).to_be_visible()
    p.get_by_role('button', name='适应文字高度', exact=True).click()
    until(lambda: element(ids[1])['geometry']['height'] > 100, '溢出提示可调整文本框高度而不改内容')
    expect(p.locator('.text-overflow-warning')).to_have_count(0)

    with p.expect_download() as download:
        p.get_by_role('button', name='导出 PPTX', exact=True).click()
    destination = root / '.local/rich-text-verified.pptx'; download.value.save_as(str(destination))
    with zipfile.ZipFile(destination) as package:
        xml = ET.fromstring(package.read('ppt/slides/slide1.xml'))
        ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main', 'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}
        shapes = xml.findall('.//p:sp', ns); assert len(shapes) == 2
        title = next(s for s in shapes if s.find('p:nvSpPr/p:cNvPr', ns).get('name') == ids[0])
        word = next(r for r in title.findall('.//a:r', ns) if r.find('a:t', ns).text == 'PPT')
        assert word.find('a:rPr', ns).get('b') == '1' and word.find('a:rPr', ns).get('sz') == '3600'
        body = next(s for s in shapes if s.find('p:nvSpPr/p:cNvPr', ns).get('name') == ids[1])
        paragraphs = body.findall('p:txBody/a:p', ns)
        assert len(paragraphs) == 3 and paragraphs[1].find('a:pPr', ns).get('lvl') == '1'
        assert all(p.find('a:pPr/a:buAutoNum', ns) is not None for p in paragraphs)
    passed('浏览器导出保留原生局部文字格式和多级编号')

    # Real MCP updates only one run and keeps the rest of the document intact.
    p.get_by_role('button', name='富文本标题', exact=True).click(); p.get_by_role('button', name='段落正文', exact=True).click(modifiers=['Shift']); p.keyboard.press('Control+g')
    until(lambda: len(current()['slides'][0].get('groups', [])) == 1, '富文本与列表可组成原生组合')
    p.get_by_role('button', name='Agent 工作区', exact=True).click(); p.get_by_label('跟随 Agent', exact=True).click()
    before_title = element(ids[0]); before_body = element(ids[1])
    probe = r'''
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';import {writeFileSync} from 'node:fs';
const [deckId,objectId,slideId]=process.argv.slice(1);const client=new Client({name:'rich-text-probe',version:'0.1.0'});
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));
async function tool(name,args){const r=await client.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(c=>c.type==='text').text);}
try{const current=await tool('object_get',{deckId,slideId,objectId});const paragraphs=structuredClone(current.object.paragraphs);const run=paragraphs[0].runs.find(r=>r.text.includes('PPT'));run.text=run.text.replace('PPT','Agent');
const proposal=await tool('proposal_create',{deckId,title:'保留局部格式，仅替换指定词语',idempotencyKey:`rich_${crypto.randomUUID()}`,readSet:[current.textDependency,...(current.groupId?[current.groupsDependency]:[])],ops:[{type:'setRichText',slideId,objectId,paragraphs}]});
const preview=await client.callTool({name:'slide_preview',arguments:{deckId,slideId,proposalId:proposal.proposalId}});const image=preview.content.find(c=>c.type==='image');if(preview.isError||!image)throw new Error('Missing rich text preview');writeFileSync('.local/rich-text-agent-preview.png',Buffer.from(image.data,'base64'));console.log(JSON.stringify(proposal));}finally{await client.close();}
'''
    result = subprocess.run(['node', '--env-file=.env', '--input-type=module', '--eval', probe, deck_id, ids[0], slide_id], cwd=root, capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stderr
    expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible()
    assert element(ids[0]) == before_title
    p.get_by_role('button', name='属性', exact=True).click()
    expect(p.locator('.property-panel .section-title').first).to_contain_text('富文本标题')
    expect(p.get_by_label('文字内容', exact=True)).to_be_disabled()
    p.locator('.right-tabs').get_by_role('button', name='Agent').click()
    passed('Agent 修改组内文字时精确定位到文本框')
    p.get_by_role('button', name='应用修改', exact=True).click()
    until(lambda: 'Agent' in element(ids[0])['text'], 'MCP 局部文字提案实时预览并通过前端批准')
    assert element(ids[1]) == before_body
    assert all(s['color'].upper() == '#C5532F' and s['bold'] for s in styles_for(ids[0], 'Agent'))
    p.get_by_role('button', name='撤销', exact=True).click()
    until(lambda: element(ids[0])['paragraphs'] == before_title['paragraphs'], '撤销 Agent 文字修改恢复内容和局部格式')
    p.get_by_role('button', name='属性', exact=True).click(); p.locator('.group-row').click(); p.keyboard.press('Control+Shift+g')
    until(lambda: not current()['slides'][0].get('groups'), '富文本组合解组后保留内容与全部格式')
    p.get_by_role('button', name='富文本标题', exact=True).click()
    p.screenshot(path=str(root / '.local/rich-text-selection.png'), full_page=True)
    p.set_viewport_size({'width': 1280, 'height': 800}); p.screenshot(path=str(root / '.local/rich-text-laptop.png'), full_page=True)
    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
    assert not errors, errors
    passed('富文本界面无整页横向溢出，浏览器无异常')
    browser.close()

(root / '.local/rich-text-check.json').write_text(json.dumps({'deckId': deck_id, 'passed': checks, 'pageErrors': errors}, ensure_ascii=False, indent=2) + '\n')
print('Rich text checks complete:', len(checks), flush=True)
