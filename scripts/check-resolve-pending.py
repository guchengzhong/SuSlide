"""Black-box Chromium Playwright acceptance checks for 409 conflict resolution, export guard, and offline coalescing."""
from pathlib import Path
import json, time, urllib.request, uuid, xml.etree.ElementTree as ET, zipfile
from playwright.sync_api import sync_playwright, expect

BASE = 'http://localhost:5173'
OUT = Path(__file__).resolve().parent.parent / '.local' / 'resolved-pending.json'
OUT.parent.mkdir(parents=True, exist_ok=True)
NS_A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
nonce = uuid.uuid4().hex[:8]
username, display_name, password = f'resolve_{nonce}', f'冲突验收 {nonce}', f'ResolvePending-{uuid.uuid4().hex}'
init_title, box_id, box_name = f'待处理冲突验收 {nonce}', f'resolve_box_{nonce}', '验收文字框'
errors: list[str] = []
report = {'username': username, 'userId': None, 'deckId': None, 'boxId': box_id, 'ok': False, 'passed': [], 'results': [], 'pageErrors': errors}

def save_report():
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

def record(name, ok, **detail):
    report['results'].append({'name': name, 'ok': bool(ok), **detail})
    if ok:
        report['passed'].append(name)
    save_report()
    assert ok, f'{name}: {detail}'
    print('PASS:', name, flush=True)

def uncommitted(text):
    t = (text or '').strip()
    return bool(t) and t != '已保存' and '待处理' not in t and any(k in t for k in ('编辑', '未保存', '未提交', '草稿', '候选', '本地', '待重新保存', '待保存', '待提交'))

def wait_until(fn, label, page=None, timeout=20):
    end, last = time.time() + timeout, None
    while time.time() < end:
        try:
            if val := fn(): return val
        except Exception as exc: last = exc
        page.wait_for_timeout(80) if page and not page.is_closed() else time.sleep(0.08)
    raise AssertionError(f'{label}: {last}' if last else label)

with sync_playwright() as pw:
    shells = sorted((Path.home() / '.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser = pw.chromium.launch(executable_path=str(shells[-1]), headless=True, args=['--no-sandbox']) if shells else pw.chromium.launch(headless=True)
    ctx = None
    try:
        ctx = browser.new_context(viewport={'width': 1440, 'height': 1000}, permissions=['clipboard-read', 'clipboard-write'])
        reg = ctx.request.post(BASE + '/api/auth/register', data={'username': username, 'name': display_name, 'password': password}, headers={'Origin': BASE})
        assert reg.status == 200, (reg.status, reg.text())
        report['userId'] = reg.json()['user']['id']
        token = next(c['value'] for c in ctx.cookies() if c['name'] == 'mappt_session')
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        login_req = urllib.request.Request(BASE + '/api/auth/login', data=json.dumps({'username': username, 'password': password}).encode(),
                                           headers={'Origin': BASE, 'Content-Type': 'application/json'})
        with opener.open(login_req, timeout=15) as login_resp:
            cookies_hdr = ';'.join(login_resp.headers.get_all('Set-Cookie') or [])
            peer_token = next(p.strip().split('=', 1)[1] for p in cookies_hdr.split(';') if p.strip().startswith('mappt_session='))
        assert peer_token and peer_token != token
        def api(path, body=None, tk=token):
            data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
            headers = {'Cookie': f'mappt_session={tk}', 'Origin': BASE, **({'Content-Type': 'application/json'} if data is not None else {})}
            with opener.open(urllib.request.Request(BASE + path, data=data, headers=headers), timeout=15) as resp: return json.loads(resp.read())

        deck = api('/api/decks', {'title': init_title})
        deck_id, slide_id = deck['id'], deck['slides'][0]['id']
        report['deckId'] = deck_id
        seed_box = {'id': box_id, 'type': 'text', 'name': box_name, 'text': '初始文字', 'geometry': {'x': 100, 'y': 180, 'width': 900, 'height': 100, 'rotation': 0},
                    'style': {'fill': '#FFFFFF', 'stroke': '#536FE7', 'strokeWidth': 0, 'color': '#17213B', 'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 34, 'bold': True, 'align': 'left', 'opacity': 1}}
        deck = api(f'/api/decks/{deck_id}/operations', {'idempotencyKey': f'seed_{nonce}', 'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': seed_box}],
            'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': deck['slides'][0]['fieldVersions']['elements']}]})['deck']
        record('注册新用户新建文稿并放置文本框且建立双独立会话', deck['revision'] == 2 and report['userId'] != 'local-editor' and peer_token != token, deckId=deck_id, userId=report['userId'])

        get_deck = lambda: api(f'/api/decks/{deck_id}')
        box_el = lambda d: next(e for s in d['slides'] for e in s['elements'] if e['id'] == box_id)
        save_text = lambda p: p.locator('.save-state').inner_text().strip()
        downloads, export_statuses = [], []
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('dialog', lambda d: d.accept())
        page.on('download', lambda d: downloads.append(d))
        page.on('response', lambda r: export_statuses.append(r.status) if '/export.pptx' in r.url else None)
        page.goto(BASE, wait_until='networkidle', timeout=60000)
        expect(page.locator('.slide-paper')).to_be_visible(timeout=20000)
        expect(page.locator('.save-state')).to_have_text('已保存', timeout=15000)
        popover = page.locator('.pending-popover')
        export_btn = page.locator('.app-header').get_by_role('button', name='导出 PPTX', exact=True)

        def set_popover(want_open):
            vis = popover.is_visible()
            if vis != want_open:
                close_btn = page.get_by_role('button', name='关闭待提交面板')
                close_btn.click() if vis and close_btn.count() else page.locator('.save-state').click()
            expect(popover).to_be_visible(timeout=10000) if want_open else expect(popover).to_be_hidden(timeout=5000)

        def select_main_box():
            expected = box_el(get_deck())['text']
            btns = page.get_by_role('button', name=box_name, exact=True)
            btns.last.click()
            inp = page.get_by_label('文字内容', exact=True)
            if btns.count() > 1 and inp.input_value() != expected:
                btns.first.click()
            expect(inp).to_have_value(expected, timeout=10000)
            return inp

        def trigger_conflict(tag, remote_val, local_val):
            expect(page.locator('.save-state')).to_have_text('已保存', timeout=15000)
            set_popover(False)
            inp = select_main_box()
            inp.click(); inp.fill(local_val); expect(inp).to_be_focused()
            wait_until(lambda: uncommitted(save_text(page)) and save_text(page), f'{tag}焦点保留未提交态', page)
            cur = api(f'/api/decks/{deck_id}', tk=peer_token)
            api(f'/api/decks/{deck_id}/operations', {
                'idempotencyKey': f'peer_{tag}_{nonce}',
                'ops': [{'type': 'setText', 'slideId': slide_id, 'objectId': box_id, 'text': remote_val}],
                'readSet': [{'targetId': box_id, 'field': 'text', 'version': box_el(cur)['fieldVersions']['text']}],
            }, tk=peer_token)
            assert box_el(get_deck())['text'] == remote_val
            with page.expect_response(lambda r: f'/api/decks/{deck_id}/operations' in r.url and r.request.method == 'POST', timeout=15000) as resp_info:
                inp.press('Tab')
            assert resp_info.value.status == 409, (resp_info.value.status, resp_info.value.text())
            wait_until(lambda: '待处理' in save_text(page), f'{tag}失焦进入409冲突态', page)
            assert box_el(get_deck())['text'] == remote_val

        remote_1, local_1, merged_1 = f'正式一_{nonce}', f'候选一_{nonce}', f'手动合并一_{nonce}'
        trigger_conflict('r1', remote_1, local_1)
        set_popover(False)
        downloads.clear(); export_statuses.clear()
        export_btn.click()
        expect(popover).to_be_visible(timeout=10000)
        page.wait_for_timeout(400)
        expect(popover).to_contain_text('当前正式文本'); expect(popover).to_contain_text('本地候选文本')
        expect(popover).to_contain_text(remote_1); expect(popover).to_contain_text(local_1)
        layout = popover.evaluate("""el => {
          const find = label => [...el.querySelectorAll('*')].find(n => !n.closest('button') && [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.includes(label)))
            || [...el.querySelectorAll('*')].reverse().find(n => !n.closest('button') && n.textContent.includes(label));
          const a = find('当前正式文本')?.getBoundingClientRect(), b = find('本地候选文本')?.getBoundingClientRect();
          return a && b ? { ax: Math.round(a.x), ay: Math.round(a.y), bx: Math.round(b.x), by: Math.round(b.y), sideBySide: Math.abs(a.x - b.x) > 30 && Math.abs(a.y - b.y) < 36 } : { sideBySide: false };
        }""")
        retry_btns = popover.get_by_role('button', name='重试未确认请求')
        no_active_retry = all((not retry_btns.nth(i).is_visible()) or retry_btns.nth(i).is_disabled() for i in range(retry_btns.count()))
        record('409冲突时导出PPTX阻断旧稿下载并展开并排对比且无有效重试按钮', not downloads and 200 not in export_statuses and layout['sideBySide'] and no_active_retry,
               downloads=len(downloads), exportStatuses=list(export_statuses), layout=layout, retryCount=retry_btns.count())

        btns = popover.locator('button')
        copy_idxs = [i for i in range(btns.count()) if btns.nth(i).is_visible() and btns.nth(i).is_enabled()
                     and '复制' in (lbl := f"{btns.nth(i).inner_text()} {btns.nth(i).get_attribute('aria-label') or ''} {btns.nth(i).get_attribute('title') or ''}")
                     and '新文本框' not in lbl]
        copied = []
        for idx in copy_idxs:
            page.evaluate("() => navigator.clipboard.writeText('')")
            btns.nth(idx).click()
            copied.append(wait_until(lambda: (v := page.evaluate("() => navigator.clipboard.readText()").strip()) and v in (local_1, remote_1) and v, f'复制按钮{idx}', page))
        assert copy_idxs and local_1 in copied and box_el(get_deck())['text'] == remote_1
        popover.get_by_role('button', name='手动合并').click()
        merge_inp = page.get_by_label('手动合并文本')
        expect(merge_inp).to_be_visible(timeout=10000)
        merge_inp.fill(merged_1)
        page.get_by_role('button', name='提交合并').click()
        wait_until(lambda: box_el(get_deck())['text'] == merged_1, '手动合并提交回读', page)
        expect(page.locator('.save-state')).to_have_text('已保存', timeout=15000)
        select_main_box()
        record('实测复制文本并完成手动合并提交后回读正式稿', box_el(get_deck())['text'] == merged_1 and local_1 in copied, copied=copied, formal=merged_1)

        remote_2, local_2 = f'正式二_{nonce}', f'我的值二_{nonce}'
        trigger_conflict('r2', remote_2, local_2)
        set_popover(True)
        expect(popover).to_contain_text(remote_2); expect(popover).to_contain_text(local_2)
        popover.get_by_role('button', name='应用我的值').click()
        wait_until(lambda: box_el(get_deck())['text'] == local_2, '应用我的值回读', page)
        expect(page.locator('.save-state')).to_have_text('已保存', timeout=15000)
        select_main_box()
        record('重复冲突测试应用我的值覆盖正式稿', box_el(get_deck())['text'] == local_2 and len(get_deck()['slides'][0]['elements']) == 1, formal=local_2)

        remote_3, local_3 = f'正式三_{nonce}', f'新文本框三_{nonce}'
        prev_ids = {e['id'] for e in get_deck()['slides'][0]['elements']}
        trigger_conflict('r3', remote_3, local_3)
        set_popover(True)
        expect(popover).to_contain_text(remote_3); expect(popover).to_contain_text(local_3)
        popover.get_by_role('button', name='复制为新文本框').click()
        d3 = wait_until(lambda: (d := get_deck()) and len(d['slides'][0]['elements']) == len(prev_ids) + 1 and d, '复制为新文本框回读', page)
        expect(page.locator('.save-state')).to_have_text('已保存', timeout=15000)
        new_box = next(e for e in d3['slides'][0]['elements'] if e['id'] not in prev_ids)
        record('重复冲突测试复制为新文本框保留正式稿并新增文本框', box_el(d3)['text'] == remote_3 and new_box['type'] == 'text' and new_box['text'] == local_3,
               formal=box_el(d3)['text'], newBoxId=new_box['id'], newBoxText=new_box['text'])

        set_popover(False)
        txt_inp = select_main_box()
        r_pre = get_deck()['revision']
        offline_queued = lambda: (t := save_text(page)) and t != '已保存' and '编辑' not in t and '保存中' not in t and '待处理' not in t and t
        try:
            ctx.set_offline(True)
            for step_txt in ('120', '140', '160'):
                txt_inp.click(); txt_inp.fill(step_txt); txt_inp.press('Tab')
                expect(txt_inp).not_to_be_focused()
                wait_until(offline_queued, f'离线Tab提交{step_txt}', page)
            assert box_el(get_deck())['text'] == remote_3
        finally:
            ctx.set_offline(False)
        wait_until(lambda: box_el(get_deck())['text'] == '160', '恢复联网自动提交160', page)
        expect(page.locator('.save-state')).to_have_text('已保存', timeout=15000)
        select_main_box()
        residual = page.evaluate("() => Object.keys(localStorage).filter(k => k.startsWith('mappt.pending.') || k.includes(':item:'))")
        if not popover.is_visible():
            page.locator('.save-state').click()
            page.wait_for_timeout(150)
        no_pending_ui = (not popover.is_visible()) or (popover.locator('.pending-item').count() == 0 and all(s not in popover.inner_text() for s in ('120', '140', '160', '版本冲突')))
        if popover.is_visible():
            set_popover(False)
        d_mid = get_deck()
        page.reload(wait_until='networkidle', timeout=60000)
        expect(page.locator('.slide-paper')).to_be_visible(timeout=20000)
        expect(page.locator('.save-state')).to_have_text('已保存', timeout=15000)
        d_final = get_deck()
        record('单用户离线文字内容120→140→160每次Tab恢复自动提交最后值且不残留',
               box_el(d_final)['text'] == '160' and d_final['revision'] == d_mid['revision'] and not residual and no_pending_ui,
               revDelta=d_final['revision'] - r_pre, residual=residual)

        with page.expect_download(timeout=30000) as dl_info:
            export_btn.click()
        with zipfile.ZipFile(dl_info.value.path()) as zf:
            slide_names = sorted(n for n in zf.namelist() if n.startswith('ppt/slides/slide') and n.endswith('.xml'))
            para_texts = [''.join(t.text or '' for t in p.iter(f'{NS_A}t')) for n in slide_names for p in ET.fromstring(zf.read(n)).iter(f'{NS_A}p')]
        record('最终网页导出PPTX验证XML包含最新值160与新文本框且无旧值残留',
               '160' in para_texts and local_3 in para_texts and '120' not in para_texts and '140' not in para_texts and remote_3 not in para_texts,
               slides=slide_names, paragraphs=para_texts)
        record('全程无浏览器脚本异常', not errors, errors=errors)
        report['ok'] = True; save_report()
    finally:
        save_report()
        for resource in (ctx, browser):
            if resource:
                try: resource.close()
                except Exception: pass
