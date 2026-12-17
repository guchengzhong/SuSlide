from browser_session import editor_context
"""Real image pixels, visual crop gestures, replacement, MCP review and native PPTX."""
from pathlib import Path
import base64
import json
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
env = dict(line.split('=', 1) for line in (root / '.env').read_text().splitlines() if '=' in line)
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
checks = []
def request(path, body=None, binary=False):
    req = urllib.request.Request('http://127.0.0.1:3001' + path, data=json.dumps(body).encode() if body is not None else None,
        headers={'Authorization': 'Bearer ' + env['SUSLIDE_EDITOR_TOKEN'], 'Content-Type': 'application/json'})
    data = opener.open(req, timeout=15).read()
    return data if binary else json.loads(data)
def png(width, height, pixel):
    def chunk(name, data): return struct.pack('>I', len(data)) + name + data + struct.pack('>I', zlib.crc32(name + data) & 0xffffffff)
    data = b''.join(b'\0' + b''.join(bytes((*pixel(x, y), 255)) for x in range(width)) for y in range(height))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(data)) + chunk(b'IEND', b'')
red, green, blue, yellow = [230, 50, 50], [40, 190, 90], [45, 90, 220], [240, 190, 25]
original = root / '.local/image-bands.png'; original.write_bytes(png(300, 100, lambda x, y: [red, green, blue][x // 100]))
replacement = root / '.local/image-replacement.png'; replacement.write_bytes(png(200, 400, lambda x, y: yellow))
deck = request('/api/decks', {'title': '图片裁剪与替换验收'})
deck_id, slide_id = deck['id'], deck['slides'][0]['id']
title_id = 'image_title_' + uuid.uuid4().hex[:10]
title = {'id': title_id, 'type': 'text', 'name': '标题', 'text': '保留原图，自由裁剪。',
    'geometry': {'x': 80, 'y': 50, 'width': 1100, 'height': 100, 'rotation': 0},
    'style': {'fill': '#FFFFFF', 'stroke': '#FFFFFF', 'strokeWidth': 0, 'color': '#17213B', 'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 34, 'bold': True, 'align': 'left', 'opacity': 1}}
request('/api/decks/' + deck_id + '/operations', {'idempotencyKey': 'image_title', 'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': 1}], 'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': title}]})
def current(): return request('/api/decks/' + deck_id)
def picture(): return next(e for e in current()['slides'][0]['elements'] if e['type'] == 'image')
def passed(label): checks.append(label); print('PASS:', label, flush=True)
def until(predicate, label):
    end = time.time() + 15
    while time.time() < end:
        if predicate():
            expect(p.locator('.save-state')).to_contain_text('已保存'); passed(label); return
        time.sleep(.1)
    p.screenshot(path=str(root / '.local/images-failure.png'), full_page=True)
    raise AssertionError(label)

with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    context = editor_context(browser,viewport={'width': 1440, 'height': 1000})
    context.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p = context.new_page(); errors = []
    p.on('pageerror', lambda error: errors.append(str(error)))
    p.goto('http://localhost:5173', wait_until='networkidle')
    p.locator('input[type=file]').set_input_files(str(original))
    until(lambda: any(e['type'] == 'image' for e in current()['slides'][0]['elements']), '上传原始多色 PNG')
    image_id, asset_id = picture()['id'], picture()['assetId']
    expect(p.get_by_role('tab', name='图片格式', exact=True)).to_have_attribute('aria-selected', 'true')
    p.get_by_label('对象width').fill('300'); p.get_by_label('对象width').press('Tab')
    until(lambda: picture()['geometry']['width'] == 300, '调整图片图框宽度')
    p.get_by_label('对象height').fill('300'); p.get_by_label('对象height').press('Tab')
    until(lambda: picture()['geometry']['height'] == 300, '调整图片图框高度')
    frame = picture()['geometry']
    def pixel(x, y, color):
        g = picture()['geometry']; scale = p.locator('.slide-paper').bounding_box()['width'] / 1280
        p.wait_for_function('''({x,y,color})=>{const c=document.querySelector('.slide-paper canvas');if(!c)return false;const v=c.getContext('2d').getImageData(x,y,1,1).data;return color.every((n,i)=>Math.abs(v[i]-n)<=2)}''', arg={'x': round((g['x'] + x) * scale), 'y': round((g['y'] + y) * scale), 'color': color})
    pixel(150, 20, [255, 255, 255]); pixel(50, 150, red); pixel(150, 150, green); pixel(250, 150, blue)
    passed('适应模式完整显示原图，图框多余区域透明留白')
    p.get_by_role('button', name='填充', exact=True).click()
    until(lambda: picture()['image']['fit'] == 'cover', '功能区切换填充模式')
    pixel(25, 25, green); pixel(275, 275, green)
    preview_bytes = request('/api/decks/' + deck_id + '/slides/' + slide_id + '/preview', binary=True)
    (root / '.local/image-server-preview.png').write_bytes(preview_bytes)
    value = p.evaluate('''({data,x,y})=>new Promise(resolve=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const ctx=c.getContext('2d');ctx.drawImage(i,0,0);resolve([...ctx.getImageData(x,y,1,1).data]);};i.src='data:image/png;base64,'+data;})''', {'data': base64.b64encode(preview_bytes).decode(), 'x': round((frame['x'] + 25) * .75), 'y': round((frame['y'] + 25) * .75)})
    assert all(abs(value[i] - green[i]) <= 2 for i in range(3)), value
    passed('真实画布与服务端 PNG 都按填充方式裁去两侧')
    p.get_by_role('button', name='拉伸', exact=True).click(); until(lambda: picture()['image']['fit'] == 'stretch', '切换拉伸模式')
    pixel(50, 25, red); pixel(250, 275, blue)

    def open_crop():
        p.locator('.image-panel').get_by_role('button', name='裁剪图片', exact=True).click()
        d = p.get_by_role('dialog', name='裁剪图片', exact=True)
        expect(d.get_by_text('原图 300 × 100', exact=True) if picture()['assetId'] == asset_id else d.get_by_text('原图 200 × 400', exact=True)).to_be_visible()
        return d
    before = picture(); revision = current()['revision']
    d = open_crop(); d.get_by_label('裁剪width百分比').fill('70'); d.get_by_label('裁剪width百分比').press('Tab'); p.keyboard.press('Escape')
    expect(d).to_have_count(0); assert picture() == before and current()['revision'] == revision
    passed('裁剪取消和 Escape 不修改正式文稿')
    d = open_crop(); d.get_by_label('裁剪width百分比').fill('33.333'); d.get_by_label('裁剪width百分比').press('Tab'); d.get_by_label('裁剪图框显示方式').select_option('cover')
    p.screenshot(path=str(root / '.local/image-crop-dialog.png'), full_page=True)
    d.get_by_role('button', name='应用裁剪', exact=True).click()
    until(lambda: abs(picture()['image']['crop']['width'] - 1 / 3) < .001, '数字裁剪应用到原生图片且保留图框')
    assert picture()['geometry'] == frame and picture()['assetId'] == asset_id
    pixel(150, 150, red)
    d = open_crop(); box = d.locator('.image-crop-box').bounding_box(); area = d.locator('.image-crop-stage').bounding_box()
    p.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2); p.mouse.down(); p.mouse.move(box['x'] + box['width'] / 2 + area['width'] / 3, box['y'] + box['height'] / 2, steps=12); p.mouse.up()
    d.get_by_role('button', name='应用裁剪', exact=True).click()
    until(lambda: abs(picture()['image']['crop']['x'] - 1 / 3) < .01, '真实鼠标移动裁剪区域')
    pixel(150, 150, green)
    before = picture(); d = open_crop(); handle = d.get_by_role('button', name='裁剪右边', exact=True).bounding_box(); area = d.locator('.image-crop-stage').bounding_box()
    p.mouse.move(handle['x'] + handle['width'] / 2, handle['y'] + handle['height'] / 2); p.mouse.down(); p.mouse.move(handle['x'] + handle['width'] / 2 + area['width'] / 6, handle['y'] + handle['height'] / 2, steps=10); p.mouse.up()
    assert float(d.get_by_label('裁剪width百分比').input_value()) > 45
    d.get_by_role('button', name='取消', exact=True).click(); assert picture() == before
    passed('真实鼠标缩放裁剪边框，取消后保持已保存区域')
    d = open_crop(); d.get_by_role('button', name='重新框选', exact=True).click(); area = d.locator('.image-crop-stage').bounding_box()
    p.mouse.move(area['x'] + area['width'] * .02, area['y'] + area['height'] * .1); p.mouse.down(); p.mouse.move(area['x'] + area['width'] * .30, area['y'] + area['height'] * .9, steps=12); p.mouse.up()
    d.get_by_role('button', name='应用裁剪', exact=True).click()
    until(lambda: abs(picture()['image']['crop']['x'] - .02) < .01 and abs(picture()['image']['crop']['width'] - .28) < .01, '重新框选可创建新的裁剪区域')
    pixel(150, 150, red)
    assert request('/api/assets/' + asset_id, binary=True) == original.read_bytes()
    passed('多次裁剪保留完整原图字节')
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: picture()['image'] == before['image'], '一次撤销恢复之前的裁剪')
    p.get_by_role('button', name='重做', exact=True).click(); until(lambda: abs(picture()['image']['crop']['width'] - .28) < .01, '重做恢复裁剪')
    p.get_by_role('region', name='图片调整', exact=True).get_by_role('button', name='恢复完整原图', exact=True).click()
    until(lambda: picture()['image']['crop'] == {'x': 0, 'y': 0, 'width': 1, 'height': 1} and picture()['image']['fit'] == 'contain', '恢复完整原图并切回适应显示')
    pixel(150, 20, [255, 255, 255])
    d = open_crop(); d.get_by_label('裁剪x百分比').fill('25'); d.get_by_label('裁剪x百分比').press('Tab'); d.get_by_label('裁剪width百分比').fill('50'); d.get_by_label('裁剪width百分比').press('Tab'); d.get_by_label('裁剪图框显示方式').select_option('cover'); d.get_by_role('button', name='应用裁剪', exact=True).click()
    until(lambda: picture()['image']['crop']['x'] == .25 and picture()['image']['crop']['width'] == .5, '替换前设置非默认裁剪')
    p.get_by_label('旋转角度').fill('30'); p.get_by_label('旋转角度').press('Tab'); until(lambda: picture()['geometry']['rotation'] == 30, '设置旋转图框')
    p.get_by_label('不透明度', exact=True).fill('50'); p.get_by_label('不透明度', exact=True).press('Tab'); until(lambda: picture()['style']['opacity'] == .5, '设置图片透明度')
    before = picture()
    with p.expect_file_chooser() as chooser: p.locator('.image-panel').get_by_role('button', name='替换图片', exact=True).click()
    chooser.value.set_files(str(replacement))
    until(lambda: picture()['assetId'] != asset_id, '保留图框替换图片资源')
    new_asset = picture()['assetId']
    assert picture()['id'] == image_id and picture()['name'] == before['name']
    assert picture()['geometry'] == before['geometry'] and picture()['style'] == before['style']
    assert picture()['image']['fit'] == 'cover' and picture()['image']['crop'] == {'x': 0, 'y': 0, 'width': 1, 'height': 1}
    passed('替换保留 ID、名称、位置/大小/旋转和透明度，并重置旧图裁剪')
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: picture()['assetId'] == asset_id and picture()['image'] == before['image'], '撤销替换恢复原图及原裁剪')
    p.get_by_role('button', name='重做', exact=True).click(); until(lambda: picture()['assetId'] == new_asset, '重做替换保留图框')

    probe = r'''
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';import {writeFileSync} from 'node:fs';
const [deckId,slideId,objectId,mode]=process.argv.slice(1),client=new Client({name:'image-editor-probe',version:'0.1.0'});
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:`Bearer ${process.env.SUSLIDE_AGENT_TOKEN}`}}}));
async function tool(name,args){const r=await client.callTool({name,arguments:args});if(r.isError)throw new Error(JSON.stringify(r));return JSON.parse(r.content.find(c=>c.type==='text').text);}
try{const current=await tool('object_get',{deckId,slideId,objectId});if(current.asset.width!==200||current.asset.height!==400)throw new Error('Missing source dimensions');
const image=mode==='fit'?{fit:'contain'}:{fit:'stretch',crop:{x:.2,y:.1,width:.5,height:.8}};
const proposal=await tool('proposal_create',{deckId,title:mode==='fit'?'按原图比例适应图框':'旧裁剪不会覆盖新设置',idempotencyKey:`image_${crypto.randomUUID()}`,readSet:[current.imageDependency,...(current.groupId?[current.groupsDependency]:[])],ops:[{type:'setImage',slideId,objectId,image}]});
const preview=await client.callTool({name:'slide_preview',arguments:{deckId,slideId,proposalId:proposal.proposalId}});const png=preview.content.find(c=>c.type==='image');if(preview.isError||!png)throw new Error('Missing image preview');writeFileSync('.local/image-agent-preview.png',Buffer.from(png.data,'base64'));console.log(JSON.stringify(proposal));}finally{await client.close();}
'''
    def mcp(mode):
        result = subprocess.run(['node', '--env-file=.env', '--input-type=module', '--eval', probe, deck_id, slide_id, image_id, mode], cwd=root, capture_output=True, text=True, timeout=30)
        assert result.returncode == 0, result.stderr
    p.get_by_role('button', name='Agent 工作区', exact=True).click(); p.get_by_label('跟随 Agent', exact=True).click(); mcp('fit')
    expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible(); assert picture()['image']['fit'] == 'cover'
    p.screenshot(path=str(root / '.local/image-agent-review.png'), full_page=True)
    p.get_by_role('button', name='应用修改', exact=True).click(); until(lambda: picture()['image']['fit'] == 'contain', 'MCP 图片提案实时预览并经前端批准')
    assert picture()['geometry'] == before['geometry'] and picture()['style'] == before['style']
    p.get_by_label('跟随 Agent', exact=True).click(); mcp('crop'); expect(p.get_by_text('Agent 草稿预览', exact=True)).to_be_visible()
    second = editor_context(browser,viewport={'width': 1280, 'height': 800}); second.add_init_script('localStorage.setItem("mappt.deck.local-editor", ' + json.dumps(deck_id) + ')')
    p2 = second.new_page(); p2.goto('http://localhost:5173', wait_until='networkidle'); p2.get_by_role('button', name='image-bands.png', exact=True).click(); p2.get_by_role('button', name='填充', exact=True).click()
    until(lambda: picture()['image']['fit'] == 'cover', '另一会话更新同一图片设置')
    p.get_by_role('button', name='应用修改', exact=True).click(); expect(p.get_by_text('内容冲突', exact=True)).to_be_visible()
    assert picture()['image']['crop'] == {'x': 0, 'y': 0, 'width': 1, 'height': 1}
    passed('旧 Agent 裁剪提案不覆盖后续人工修改')
    p.get_by_role('button', name='属性', exact=True).click(); p.get_by_role('button', name='image-bands.png', exact=True).click()
    p.get_by_role('button', name='锁定image-bands.png', exact=True).click(); until(lambda: picture().get('locked'), '锁定图片保护裁剪与替换')
    expect(p.locator('.image-panel').get_by_role('button', name='裁剪图片', exact=True)).to_be_disabled(); expect(p.locator('.image-panel').get_by_role('button', name='替换图片', exact=True)).to_be_disabled()
    p.get_by_role('button', name='解锁image-bands.png', exact=True).click(); until(lambda: not picture().get('locked'), '解锁恢复图片编辑')
    p.get_by_role('button', name='标题', exact=True).click(); p.get_by_role('button', name='image-bands.png', exact=True).click(modifiers=['Shift']); p.keyboard.press('Control+g')
    until(lambda: len(current()['slides'][0].get('groups', [])) == 1, '图片可与文字组成原生组合')
    p.get_by_role('button', name='image-bands.png', exact=True).dblclick(); d = p.get_by_role('dialog', name='裁剪图片', exact=True); expect(d).to_be_visible()
    d.get_by_label('裁剪x百分比').fill('10'); d.get_by_label('裁剪x百分比').press('Tab'); d.get_by_label('裁剪width百分比').fill('80'); d.get_by_label('裁剪width百分比').press('Tab'); d.get_by_role('button', name='应用裁剪', exact=True).click()
    until(lambda: picture()['image']['crop']['x'] == .1 and picture()['image']['crop']['width'] == .8, '双击组内图片可裁剪而不解组')
    saved_image = picture(); p.locator('.group-row').click(); p.keyboard.press('Control+c'); p.keyboard.press('Control+v')
    until(lambda: len(current()['slides'][0]['elements']) == 4, '组合复制保留图片裁剪和资源引用')
    copied = next(e for e in current()['slides'][0]['elements'] if e['type'] == 'image' and e['id'] != image_id)
    assert copied['image'] == saved_image['image'] and copied['assetId'] == new_asset
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: len(current()['slides'][0]['elements']) == 2, '一次撤销图片组合副本')
    p.get_by_role('button', name='复制页面', exact=True).click(); until(lambda: len(current()['slides']) == 2, '复制页面保留图片裁剪')
    assert next(e for e in current()['slides'][1]['elements'] if e['type'] == 'image')['image'] == saved_image['image']
    p.get_by_role('button', name='撤销', exact=True).click(); until(lambda: len(current()['slides']) == 1, '撤销图片页面副本')
    p.reload(wait_until='networkidle'); p.get_by_role('button', name='image-bands.png', exact=True).dblclick(); d = p.get_by_role('dialog', name='裁剪图片', exact=True)
    expect(d.get_by_label('裁剪x百分比')).to_have_value('10'); expect(d.get_by_label('裁剪width百分比')).to_have_value('80'); d.get_by_role('button', name='取消', exact=True).click()
    passed('刷新后保留图片资源与非破坏性裁剪')
    with p.expect_download() as download: p.get_by_role('button', name='导出 PPTX', exact=True).click()
    destination = root / '.local/image-editor-verified.pptx'; download.value.save_as(str(destination))
    with zipfile.ZipFile(destination) as package:
        xml = ET.fromstring(package.read('ppt/slides/slide1.xml'))
        ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main', 'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}
        group = xml.find('.//p:grpSp', ns); pic = group.find('p:pic', ns); assert pic is not None
        assert pic.find('p:spPr/a:xfrm', ns).get('rot') == str(30 * 60000)
        assert pic.find('p:blipFill/a:blip/a:alphaModFix', ns).get('amt') == '50000'
        assert pic.find('p:blipFill/a:srcRect', ns).get('l') == '10000'
        assert any(package.read(name) == replacement.read_bytes() for name in package.namelist() if name.startswith('ppt/media/') and not name.endswith('/'))
    passed('原生 PPTX 保留图片组合、裁剪、旋转、透明度和原始资源')
    p.screenshot(path=str(root / '.local/image-editor-selection.png'), full_page=True)
    p.set_viewport_size({'width': 1280, 'height': 800}); p.screenshot(path=str(root / '.local/image-editor-laptop.png'), full_page=True)
    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
    jpeg = root / '.local/image-photo.jpg'
    encoded = p.evaluate('''()=>{const c=document.createElement('canvas');c.width=120;c.height=60;const x=c.getContext('2d');x.fillStyle='rgb(30,175,200)';x.fillRect(0,0,120,60);return c.toDataURL('image/jpeg',.95).split(',')[1];}''')
    jpeg.write_bytes(base64.b64decode(encoded)); p.locator('input[type=file]').set_input_files(str(jpeg))
    until(lambda: any(e['name'] == 'image-photo.jpg' for e in current()['slides'][0]['elements']), 'JPEG 图片可上传并保持原始编码')
    photo = next(e for e in current()['slides'][0]['elements'] if e['name'] == 'image-photo.jpg'); photo_id = photo['id']
    scale = p.locator('.slide-paper').bounding_box()['width'] / 1280; g = photo['geometry']
    p.wait_for_function('''({x,y})=>{const c=document.querySelector('.slide-paper canvas'),v=c.getContext('2d').getImageData(x,y,1,1).data;return Math.abs(v[0]-30)<6&&Math.abs(v[1]-175)<6&&Math.abs(v[2]-200)<6;}''', arg={'x': round((g['x'] + g['width'] / 2) * scale), 'y': round((g['y'] + g['height'] / 2) * scale)})
    passed('JPEG 实际像素在画布正确解码')
    p.locator('.image-panel').get_by_role('button', name='裁剪图片', exact=True).click(); d = p.get_by_role('dialog', name='裁剪图片', exact=True)
    expect(d.get_by_text('原图 120 × 60', exact=True)).to_be_visible()
    d.get_by_label('裁剪x百分比').fill('25'); d.get_by_label('裁剪x百分比').press('Tab'); d.get_by_label('裁剪width百分比').fill('50'); d.get_by_label('裁剪width百分比').press('Tab'); d.get_by_label('裁剪图框显示方式').select_option('cover'); d.get_by_role('button', name='应用裁剪', exact=True).click()
    until(lambda: next(e for e in current()['slides'][0]['elements'] if e['id'] == photo_id)['image']['crop']['width'] == .5, 'JPEG 可执行非破坏性裁剪')
    with p.expect_download() as download: p.get_by_role('button', name='导出 PPTX', exact=True).click()
    destination = root / '.local/jpeg-editor-verified.pptx'; download.value.save_as(str(destination))
    with zipfile.ZipFile(destination) as package:
        xml = ET.fromstring(package.read('ppt/slides/slide1.xml')); pic = next(pic for pic in xml.findall('.//p:pic', ns) if pic.find('p:nvPicPr/p:cNvPr', ns).get('name') == photo_id)
        assert pic.find('p:blipFill/a:srcRect', ns).get('l') == '25000'
        assert any(package.read(name) == jpeg.read_bytes() for name in package.namelist() if name.startswith('ppt/media/') and not name.endswith('/'))
    passed('PPTX 保留 JPEG 原始字节及原生裁剪')
    assert not errors, errors
    passed('图片编辑界面无整页横向溢出，浏览器无异常')
    second.close(); browser.close()

(root / '.local/images-check.json').write_text(json.dumps({'deckId': deck_id, 'passed': checks, 'pageErrors': errors}, ensure_ascii=False, indent=2) + '\n')
print('Image editor checks complete:', len(checks), flush=True)
