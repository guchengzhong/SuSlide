"""Independent-account browser acceptance. --live also executes the configured real Codex."""
import argparse
import json
from pathlib import Path
import subprocess
import time
import urllib.request
import uuid
from playwright.sync_api import sync_playwright, expect

args = argparse.ArgumentParser()
args.add_argument('--live', action='store_true')
options = args.parse_args()
root = Path(__file__).resolve().parent.parent
output = root / '.local' / 'learning'
output.mkdir(parents=True, exist_ok=True)
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
cookie = ''
checks = []

def request(route, body=None):
    global cookie
    req = urllib.request.Request('http://127.0.0.1:3001' + route,
        data=None if body is None else json.dumps(body).encode(),
        headers={'Content-Type': 'application/json', 'Origin': 'http://localhost:5173', 'Cookie': cookie})
    with opener.open(req, timeout=30) as response:
        if response.headers.get('Set-Cookie'):
            cookie = response.headers['Set-Cookie'].split(';')[0]
        return json.load(response)

account = request('/api/auth/register', {'username': 'learn_ui_' + uuid.uuid4().hex[:12], 'name': '技能经验验收', 'password': 'Test-' + uuid.uuid4().hex})
user_id = account['user']['id']
deck = request('/api/decks', {'title': '技能与个人经验 · 独立验收'})
deck_id = deck['id']
slide_id = deck['slides'][0]['id']
object_id = 'title_' + uuid.uuid4().hex[:12]
element = {'id': object_id, 'type': 'text', 'name': '验收标题', 'text': '原标题',
    'geometry': {'x': 100, 'y': 100, 'width': 600, 'height': 110, 'rotation': 0},
    'style': {'fill': '#FFFFFF', 'stroke': '#17213B', 'strokeWidth': 0, 'color': '#17213B',
              'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 24, 'bold': False, 'align': 'left', 'opacity': 1}}
deck = request(f'/api/decks/{deck_id}/operations', {'idempotencyKey': 'seed_' + uuid.uuid4().hex,
    'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': 1}],
    'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': element}]})['deck']
credential = request(f'/api/decks/{deck_id}/agents', {'name': '浏览器验收外部 Agent', 'slideIds': [slide_id]})
node = """
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
let input='';for await(const part of process.stdin)input+=part;const config=JSON.parse(input);
const client=new Client({name:'learning-browser',version:'1.0'});
try{await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'),{requestInit:{headers:{Authorization:'Bearer '+config.token}}}));
const result=await client.callTool({name:config.name,arguments:config.args});if(result.isError)throw Error(JSON.stringify(result));console.log(result.content.find(c=>c.type==='text').text)}finally{await client.close()}
"""
def tool(name, arguments):
    result = subprocess.run(['node', '--input-type=module', '-e', node], cwd=root,
        input=json.dumps({'token': credential['token'], 'name': name, 'args': arguments}), text=True, capture_output=True, check=True)
    return json.loads(result.stdout)

context = tool('task_context', {'deckId': deck_id, 'prompt': '修改标题'})
proposal = tool('proposal_create', {'deckId': deck_id, 'title': '初次标题修改', 'contextId': context['id'],
    'idempotencyKey': 'proposal_' + uuid.uuid4().hex,
    'readSet': [{'targetId': object_id, 'field': 'style', 'version': deck['slides'][0]['elements'][0]['fieldVersions']['style']}],
    'ops': [{'type': 'setStyle', 'slideId': slide_id, 'objectId': object_id, 'style': {'bold': True}}]})
request(f"/api/proposals/{proposal['proposalId']}/apply", {'idempotencyKey': 'apply_' + uuid.uuid4().hex})
assert not request(f'/api/decks/{deck_id}/learning')['experiences']
checks.append('自动应用本身不产生满意经验')
live_result = None

with sync_playwright() as pw:
    browsers = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(browsers[-1]), args=['--no-sandbox']) if browsers else pw.chromium.launch()
    browser_context = browser.new_context(viewport={'width': 1440, 'height': 1000})
    name, value = cookie.split('=', 1)
    browser_context.add_cookies([{'name': name, 'value': value, 'url': 'http://localhost:5173'}])
    browser_context.add_init_script(f'localStorage.setItem("mappt.deck.{user_id}", {json.dumps(deck_id)})')
    page = browser_context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto('http://localhost:5173', wait_until='networkidle')
    expect(page.get_by_label('文稿名称')).to_have_value('技能与个人经验 · 独立验收')
    page.get_by_role('button', name='Agent 工作区', exact=True).click()
    panel = page.locator('.learning-panel')
    panel.locator(':scope > summary').click()
    expect(panel.get_by_text('局部改稿@1.1.0、交付质检@1.2.0')).to_be_visible()
    page.get_by_label('改稿反馈与偏好').fill('后续同类改稿的标题字号用28pt，保留原有内容与位置。')
    # A concurrent proposal must not silently redirect a feedback draft to another task.
    current = request(f'/api/decks/{deck_id}')
    tool('proposal_create', {'deckId': deck_id, 'title': '并发到达的另一份提案', 'contextId': context['id'],
        'idempotencyKey': 'concurrent_' + uuid.uuid4().hex,
        'readSet': [{'targetId': object_id, 'field': 'text', 'version': current['slides'][0]['elements'][0]['fieldVersions']['text']}],
        'ops': [{'type': 'setText', 'slideId': slide_id, 'objectId': object_id, 'text': '另一份候选'}]})
    expect(page.get_by_label('反馈对应提案').locator('option')).to_have_count(2)
    expect(page.get_by_label('反馈对应提案')).to_have_value(proposal['proposalId'])
    checks.append('新提案并发到达时保留反馈原目标')
    page.get_by_role('button', name='提交反馈并积累经验').click()
    expect(panel.get_by_role('status')).to_contain_text('提炼为个人经验')
    memory = panel.locator('[data-experience-id]').first
    expect(memory.get_by_label('经验内容')).to_have_value('用户指出需要改进：后续同类改稿的标题字号用28pt，保留原有内容与位置。')
    memory_id = memory.get_attribute('data-experience-id')
    next_context = tool('task_context', {'deckId': deck_id, 'prompt': '修改标题'})
    assert any(e['id'] == memory_id and '28pt' in e['summary'] for e in next_context['experiences'])
    checks.append('网页提交反馈，外部 MCP 下一次获取个人偏好及版本')
    page.screenshot(path=str(output / 'personal-feedback.png'))

    if options.live:
        panel.locator(':scope > summary').click()
        page.get_by_label('Codex 任务描述').fill('请只把当前页标题文字改成“经验学习验证”，并参考我的个人字号偏好调整字号，保留对象位置、颜色和其他内容。提交一份待审提案。')
        page.get_by_role('button', name='开始任务', exact=True).click()
        expect(page.locator('.task-card').first).to_be_visible(timeout=15000)
        task_id = page.locator('.task-card').first.get_attribute('data-task-id')
        deadline = time.time() + 330
        while time.time() < deadline:
            task = request(f'/api/decks/{deck_id}/tasks/{task_id}')
            if task['status'] not in ('queued', 'running'):
                break
            time.sleep(1)
        assert task['status'] == 'completed', {'status': task['status'], 'error': task.get('error')}
        assert task['proposalIds'], '真实 Codex 未提交提案'
        candidate = request('/api/proposals/' + task['proposalIds'][-1])
        target = next(e for e in candidate['draft']['slides'][0]['elements'] if e['id'] == object_id)
        assert target['text'] == '经验学习验证'
        assert target['style']['fontSizePt'] == 28, target['style']['fontSizePt']
        assert target['geometry'] == element['geometry']
        live_result = {'taskId': task_id, 'proposalId': candidate['id'], 'contextId': candidate.get('learningContextId'), 'text': target['text'], 'fontSizePt': target['style']['fontSizePt']}
        checks.append('真实 Codex 读取个人偏好，在不改位置的前提下生成28pt标题提案')
        page.screenshot(path=str(output / 'live-codex.png'))
        panel.locator(':scope > summary').click()

    memory = panel.locator(f'[data-experience-id="{memory_id}"]')
    memory.get_by_role('button', name='停用', exact=True).click()
    expect(memory.get_by_text('已停用', exact=False)).to_be_visible()
    assert not any(e['id'] == memory_id for e in tool('task_context', {'deckId': deck_id, 'prompt': '修改标题'})['experiences'])
    memory.get_by_role('button', name='启用', exact=True).click()
    expect(memory.get_by_role('button', name='停用', exact=True)).to_be_visible()
    memory.get_by_label('经验内容').fill('今后同类标题字号用30pt。')
    memory.get_by_role('button', name='保存纠正', exact=True).click()
    expect(panel.get_by_role('status')).to_contain_text('经验已更新')
    updated_context = tool('task_context', {'deckId': deck_id, 'prompt': '修改标题'})
    assert any(e['id'] == memory_id and e['summary'] == '今后同类标题字号用30pt。' for e in updated_context['experiences'])
    memory.get_by_role('button', name='删除', exact=True).click()
    expect(memory).to_have_count(0)
    assert not any(e['id'] == memory_id for e in tool('task_context', {'deckId': deck_id, 'prompt': '修改标题'})['experiences'])
    checks.append('网页停用、重新启用、纠正及删除实际影响后续 MCP 检索')
    assert not errors, errors
    page.screenshot(path=str(output / 'experience-controls.png'))
    browser.close()

result = {'deckId': deck_id, 'userId': user_id, 'checks': checks, 'liveCodex': live_result}
(output / ('live-result.json' if options.live else 'browser-result.json')).write_text(json.dumps(result, ensure_ascii=False, indent=2))
print(json.dumps(result, ensure_ascii=False, indent=2))
