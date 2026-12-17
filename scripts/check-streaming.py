"""Real browser + MCP progressive-draft checks using a new account. --live adds real Codex."""
import argparse
import io
import json
from pathlib import Path
import subprocess
import time
import urllib.request
import uuid
from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright, expect

parser = argparse.ArgumentParser()
parser.add_argument('--live', action='store_true')
options = parser.parse_args()
root = Path(__file__).resolve().parent.parent
output = root / '.local' / 'streaming'
output.mkdir(parents=True, exist_ok=True)
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
cookie = ''
checks = []

def request(route, body=None):
    global cookie
    req = urllib.request.Request('http://127.0.0.1:3001' + route, data=None if body is None else json.dumps(body).encode(), headers={'Cookie': cookie, 'Origin': 'http://localhost:5173', 'Content-Type': 'application/json'})
    with opener.open(req, timeout=30) as response:
        if response.headers.get('Set-Cookie'):
            cookie = response.headers['Set-Cookie'].split(';')[0]
        return json.load(response)

account = request('/api/auth/register', {'username': 'stream_ui_' + uuid.uuid4().hex[:12], 'name': '实时草稿验收', 'password': 'Test-' + uuid.uuid4().hex})
user_id = account['user']['id']
deck = request('/api/decks', {'title': '逐组实时草稿 · 独立验收'})
deck_id, slide_id = deck['id'], deck['slides'][0]['id']
title_id, body_id = 'title_' + uuid.uuid4().hex[:12], 'body_' + uuid.uuid4().hex[:12]
style = {'fill': '#FFFFFF', 'stroke': '#17213B', 'strokeWidth': 0, 'color': '#17213B', 'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 28, 'bold': False, 'align': 'left', 'opacity': 1}
elements = [{'id': key, 'type': 'text', 'name': name, 'text': text, 'geometry': {'x': 100, 'y': y, 'width': 900, 'height': 100, 'rotation': 0}, 'style': style} for key, name, text, y in [(title_id, '标题', '原始标题', 100), (body_id, '正文', '原始正文', 300)]]
deck = request(f'/api/decks/{deck_id}/operations', {'idempotencyKey': 'seed_' + uuid.uuid4().hex, 'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': 1}], 'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': e} for e in elements]})['deck']
credential = request(f'/api/decks/{deck_id}/agents', {'name': '分组编辑验收 Agent', 'slideIds': [slide_id]})
node = """
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
let input='';for await(const chunk of process.stdin)input+=chunk;const config=JSON.parse(input);
const client=new Client({name:'stream-browser',version:'1.0'});
try{await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:'Bearer '+config.token}}}));
const result=await client.callTool({name:config.name,arguments:config.args});const data=JSON.parse(result.content.find(c=>c.type==='text').text);console.log(JSON.stringify({error:Boolean(result.isError),data}));}finally{await client.close()}
"""
def tool(name, arguments, error=False):
    result = subprocess.run(['node', '--input-type=module', '-e', node], cwd=root, input=json.dumps({'token': credential['token'], 'name': name, 'args': arguments}), text=True, capture_output=True, check=True)
    value = json.loads(result.stdout)
    assert value['error'] == error, value
    return value['data']

def update(state, object_id, text):
    read = tool('object_get', {'deckId': deck_id, 'draftId': state['draftId'], 'slideId': slide_id, 'objectId': object_id})
    return tool('draft_update', {'deckId': deck_id, 'draftId': state['draftId'], 'expectedVersion': state['version'], 'idempotencyKey': 'step_' + uuid.uuid4().hex, 'label': '更新标题组' if object_id == title_id else '更新正文组', 'readSet': [read['textDependency']], 'ops': [{'type': 'setText', 'slideId': slide_id, 'objectId': object_id, 'text': text}]})

def crop(data, top):
    image = Image.open(io.BytesIO(data)).convert('RGB')
    scale = image.width / 1280
    return image.crop(tuple(round(v * scale) for v in [90, top, 1050, top + 115]))

live = None
with sync_playwright() as pw:
    paths = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(paths[-1]), args=['--no-sandbox']) if paths else pw.chromium.launch()
    browser_context = browser.new_context(viewport={'width': 1440, 'height': 1000})
    name, value = cookie.split('=', 1)
    browser_context.add_cookies([{'name': name, 'value': value, 'url': 'http://localhost:5173'}])
    browser_context.add_init_script(f'localStorage.setItem("mappt.deck.{user_id}",{json.dumps(deck_id)});localStorage.setItem("mappt.autoApprove.{user_id}.{deck_id}","true");window.testSockets=[];const NativeSocket=window.WebSocket;window.WebSocket=class extends NativeSocket{{constructor(...args){{super(...args);window.testSockets.push(this)}}}};')
    page = browser_context.new_page()
    errors, events = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    def websocket(ws):
        def receive(frame):
            try:
                event = json.loads(frame)
                if event.get('deckId') == deck_id:
                    events.append(event)
            except (ValueError, TypeError):
                pass
        ws.on('framereceived', receive)
    page.on('websocket', websocket)
    page.goto('http://localhost:5173', wait_until='networkidle')
    expect(page.get_by_label('文稿名称')).to_have_value('逐组实时草稿 · 独立验收')
    page.get_by_role('button', name='Agent 工作区', exact=True).click()
    page.get_by_label('跟随实时草稿').click()
    expect(page.get_by_label('免审核自动合入')).to_have_attribute('aria-pressed', 'true')
    state = tool('draft_begin', {'deckId': deck_id, 'title': '逐组可见与原子撤销', 'idempotencyKey': 'begin_' + uuid.uuid4().hex})
    card = page.locator(f'[data-proposal-id="{state["draftId"]}"]')
    expect(card.get_by_text('正在生成', exact=True)).to_be_visible()
    expect(page.locator('.canvas-mode')).to_contain_text('正在生成')
    canvas = page.locator('.slide-paper')
    original = canvas.screenshot()
    state = update(state, title_id, '第一组：实时更新标题')
    expect(card.locator('[data-draft-groups="1"]')).to_be_visible()
    expect(page.locator('.ghost-element-highlight.current-group')).to_have_count(1)
    first = canvas.screenshot()
    assert ImageChops.difference(crop(original, 300), crop(first, 300)).getbbox() is None, '第一组不应改变正文画面'
    assert ImageChops.difference(crop(original, 100), crop(first, 100)).getbbox(), '标题画面应已发生真实变化'
    assert request(f'/api/decks/{deck_id}')['revision'] == deck['revision'], '生成中不能自动合入'
    (output / 'group-one.png').write_bytes(first)
    checks.append('第一组到达后标题像素改变，正文像素保持，自动合入仍等待完成')

    # Disconnect the real subscription, append the next group, then recover from persisted state.
    browser_context.set_offline(True)
    page.evaluate('window.testSockets.filter(s=>s.url.includes("/api/events/ws")).forEach(s=>s.close())')
    state = update(state, body_id, '第二组：断线期间的正文更新')
    browser_context.set_offline(False)
    expect(card.locator('[data-draft-groups="2"]')).to_be_visible(timeout=20000)
    second = canvas.screenshot()
    assert ImageChops.difference(crop(first, 300), crop(second, 300)).getbbox()
    assert request(f'/api/decks/{deck_id}')['revision'] == deck['revision']
    (output / 'group-two-recovered.png').write_bytes(second)
    checks.append('断线期间第二组已持久化，重连恢复正文画面及最新草稿版本')
    state = tool('draft_get', {'deckId': deck_id, 'draftId': state['draftId']})
    state = tool('draft_update', {'deckId': deck_id, 'draftId': state['draftId'], 'expectedVersion': state['version'], 'idempotencyKey': 'checking', 'phase': 'checking', 'label': '检查两组结果'})
    expect(card.get_by_text('预览检查', exact=True)).to_be_visible()
    tool('draft_finish', {'deckId': deck_id, 'draftId': state['draftId'], 'expectedVersion': state['version'], 'idempotencyKey': 'finish'})
    expect(card.get_by_text('已应用', exact=True)).to_be_visible(timeout=15000)
    assert request(f'/api/decks/{deck_id}')['revision'] == deck['revision'] + 1
    page.locator('.canvas-workspace').focus()
    page.keyboard.press('Control+z')
    expect(page.locator('.save-state')).to_contain_text('已保存')
    deadline = time.time() + 10
    while time.time() < deadline:
        formal = request(f'/api/decks/{deck_id}')
        if formal['slides'][0]['elements'][0]['text'] == '原始标题':
            break
        page.wait_for_timeout(100)
    assert [e['text'] for e in formal['slides'][0]['elements']] == ['原始标题', '原始正文']
    checks.append('finish 后才自动整批合入，Ctrl+Z 一次恢复两组内容')

    page.get_by_label('免审核自动合入').click()
    if page.get_by_label('跟随实时草稿').get_attribute('aria-pressed') != 'true':
        page.get_by_label('跟随实时草稿').click()
    stopped = tool('draft_begin', {'deckId': deck_id, 'title': '中途停止验收', 'idempotencyKey': 'stop_' + uuid.uuid4().hex})
    stopped = update(stopped, title_id, '中途停止的标题候选')
    stop_card = page.locator(f'[data-proposal-id="{stopped["draftId"]}"]')
    expect(stop_card.locator('[data-draft-groups="1"]')).to_be_visible()
    stop_card.get_by_role('button', name='停止生成，保留草稿', exact=True).click()
    expect(stop_card.get_by_text('已停止 · 可审阅部分', exact=True)).to_be_visible()
    rejected = tool('draft_update', {'deckId': deck_id, 'draftId': stopped['draftId'], 'expectedVersion': stopped['version'], 'idempotencyKey': 'late', 'label': '停止后不得继续'}, error=True)
    assert rejected['code'] == 'DRAFT_CLOSED'
    assert request(f'/api/decks/{deck_id}')['slides'][0]['elements'][0]['text'] == '原始标题'
    page.screenshot(path=str(output / 'stopped.png'))
    checks.append('网页中途停止保留部分草稿，后续写入被拒绝，正式稿保持原状')

    if options.live:
        page.get_by_role('button', name='返回正式稿', exact=False).click()
        text = '请分两组修改当前页：先将标题改为“实时创作，从标题开始”，立即推送这一组；再将正文改为“逐组更新，最后统一应用”，立即推送第二组。保留位置和样式。使用实时增量草稿，完成预览检查后结束生成。'
        page.get_by_label('Codex 任务描述').fill(text)
        start = time.monotonic()
        page.get_by_role('button', name='开始任务', exact=True).click()
        expect(page.locator('.task-card').first).to_be_visible(timeout=15000)
        task_id = page.locator('.task-card').first.get_attribute('data-task-id')
        first_visible = None
        deadline = time.time() + 330
        while time.time() < deadline:
            task = request(f'/api/decks/{deck_id}/tasks/{task_id}')
            progress_events = [e for e in events if e.get('kind') == 'proposal.progress' and e.get('actor', {}).get('id') == task['agentId'] and e['data'].get('proposal', {}).get('stream', {}).get('groups', 0) > 0]
            if progress_events and first_visible is None:
                first_visible = round((time.monotonic() - start) * 1000)
                assert task['status'] == 'running', '首个可见组应在任务结束前到达'
                assert request(f'/api/decks/{deck_id}')['slides'][0]['elements'][0]['text'] == '原始标题'
                page.screenshot(path=str(output / 'live-first-group.png'))
            if task['status'] not in ('queued', 'running'):
                break
            page.wait_for_timeout(200)
        assert task['status'] == 'completed', {'status': task['status'], 'error': task.get('error')}
        assert first_visible is not None, '真实 Codex 没有逐组推送'
        candidate = request('/api/proposals/' + task['proposalIds'][-1])
        assert candidate['status'] == 'pending'
        assert candidate['stream']['groups'] >= 2
        result_texts = [e['text'] for e in candidate['draft']['slides'][0]['elements']]
        assert result_texts == ['实时创作，从标题开始', '逐组更新，最后统一应用'], result_texts
        assert [e['geometry'] for e in candidate['draft']['slides'][0]['elements']] == [e['geometry'] for e in elements]
        live = {'taskId': task_id, 'proposalId': candidate['id'], 'groups': candidate['stream']['groups'], 'firstVisibleMs': first_visible, 'taskDurationMs': round((time.monotonic() - start) * 1000), 'status': candidate['status']}
        page.screenshot(path=str(output / 'live-finished.png'))
        checks.append('真实 Codex 在任务运行中逐组推送，最后统一进入待审')
    assert not errors, errors
    browser.close()

result = {'deckId': deck_id, 'checks': checks, 'liveCodex': live}
(output / ('live-result.json' if options.live else 'browser-result.json')).write_text(json.dumps(result, ensure_ascii=False, indent=2))
print(json.dumps(result, ensure_ascii=False, indent=2))
