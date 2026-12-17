"""Black-box Chromium Playwright acceptance checks for typing persistence and draft safety."""
from pathlib import Path
import json, time, urllib.request, uuid
from playwright.sync_api import sync_playwright, expect

BASE = 'http://localhost:5173'
OUT = Path(__file__).resolve().parent.parent / '.local' / 'typing-safety.json'
OUT.parent.mkdir(parents=True, exist_ok=True)
nonce = uuid.uuid4().hex[:8]
username, display_name, password = f'typing_{nonce}', f'输入验收 {nonce}', f'TypingSafety-{uuid.uuid4().hex}'
init_title, box_id, box_name = f'输入持久化验收 {nonce}', f'typing_box_{nonce}', '验收文字框'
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
        ctx = browser.new_context(viewport={'width': 1440, 'height': 1000})
        reg = ctx.request.post(BASE + '/api/auth/register', data={'username': username, 'name': display_name, 'password': password}, headers={'Origin': BASE})
        assert reg.status == 200, (reg.status, reg.text())
        report['userId'] = reg.json()['user']['id']
        token = next(c['value'] for c in ctx.cookies() if c['name'] == 'mappt_session')
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        def api(path, body=None):
            data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
            headers = {'Cookie': f'mappt_session={token}', 'Origin': BASE, **({'Content-Type': 'application/json'} if data is not None else {})}
            with opener.open(urllib.request.Request(BASE + path, data=data, headers=headers), timeout=15) as resp: return json.loads(resp.read())
        deck = api('/api/decks', {'title': init_title})
        deck_id, slide_id = deck['id'], deck['slides'][0]['id']
        report['deckId'] = deck_id
        seed_box = {'id': box_id, 'type': 'text', 'name': box_name, 'text': '初始文字', 'geometry': {'x': 100, 'y': 180, 'width': 900, 'height': 100, 'rotation': 0},
                    'style': {'fill': '#FFFFFF', 'stroke': '#536FE7', 'strokeWidth': 0, 'color': '#17213B', 'fontFamily': 'Noto Sans CJK SC', 'fontSizePt': 34, 'bold': True, 'align': 'left', 'opacity': 1}}
        deck = api(f'/api/decks/{deck_id}/operations', {'idempotencyKey': f'seed_{nonce}', 'ops': [{'type': 'addElement', 'slideId': slide_id, 'element': seed_box}],
            'readSet': [{'targetId': slide_id, 'field': 'elements', 'version': deck['slides'][0]['fieldVersions']['elements']}]})['deck']
        record('公开注册独立账号并创建文稿与文字框', deck['revision'] == 2 and report['userId'] != 'local-editor', deckId=deck_id, userId=report['userId'])
        get_deck, version_count = (lambda: api(f'/api/decks/{deck_id}')), (lambda: len(api(f'/api/decks/{deck_id}/versions?limit=100')['versions']))
        box_el, save_text = (lambda d: next(e for s in d['slides'] for e in s['elements'] if e['id'] == box_id)), (lambda p: p.locator('.save-state').inner_text().strip())
        def wait_uncommitted(p, label):
            def probe():
                t = save_text(p)
                return t if uncommitted(t) else None
            return wait_until(probe, label, p)
        def matched_deck(entry_kind, expected):
            d = get_deck()
            return d if (d['title'] == expected if entry_kind == '标题' else box_el(d)['text'] == expected) else None
        def open_page():
            p = ctx.new_page(); p.on('pageerror', lambda e: errors.append(str(e))); p.on('dialog', lambda d: d.accept())
            p.goto(BASE, wait_until='networkidle', timeout=60000); expect(p.locator('.slide-paper')).to_be_visible(timeout=20000)
            return p
        def reload_page(p):
            p.reload(wait_until='networkidle', timeout=60000); expect(p.locator('.slide-paper')).to_be_visible(timeout=20000)
        def type_unblurred(p, entry, text):
            if entry == '标题': el = p.get_by_label('文稿名称', exact=True); el.click()
            else:
                p.get_by_role('button', name=box_name, exact=True).click()
                if entry == '画布': p.get_by_role('button', name='在画布中编辑', exact=True).click()
                el = p.get_by_label('画布文字编辑' if entry == '画布' else '文字内容', exact=True)
                if entry != '画布': el.click()
            el.fill(text + '_草稿'); el.fill(text); expect(el).to_be_focused()
            return el

        page = open_page(); expect(page.locator('.save-state')).to_have_text('已保存')
        r0, unblur_val = get_deck()['revision'], f'未失焦保持态_{nonce}'
        el = type_unblurred(page, '属性', unblur_val)
        st1 = wait_uncommitted(page, '未失焦进入编辑态')
        el.fill(unblur_val + '_续写'); st2 = save_text(page)
        record('未失焦输入保持编辑或本地未提交态且不误报已保存', st2 != '已保存' and uncommitted(st2) and get_deck()['revision'] == r0, state1=st1, state2=st2)
        el.press('Tab'); wait_until(lambda: box_el(get_deck())['text'] == unblur_val + '_续写', '失焦提交基线', page)
        expect(page.locator('.save-state')).to_have_text('已保存', timeout=15000)

        for mode, mode_name in (('reload', '点页面刷新'), ('close', '直接关闭重开'), ('offline_close', '离线关闭再联网')):
            for entry in ('画布', '属性', '标题'):
                expect(page.locator('.save-state')).to_have_text('已保存', timeout=15000)
                r0, v0, val = get_deck()['revision'], version_count(), f'{entry}_{mode_name}_{nonce}'
                try:
                    if mode == 'offline_close': ctx.set_offline(True)
                    type_unblurred(page, entry, val)
                    st = wait_uncommitted(page, f'{entry}未失焦态')
                    assert get_deck()['revision'] == r0
                    if mode == 'reload': reload_page(page)
                    else:
                        with page.expect_event('close'): page.close(run_before_unload=True)
                        if mode == 'offline_close':
                            assert get_deck()['revision'] == r0
                            ctx.set_offline(False)
                        page = open_page()
                finally: ctx.set_offline(False)
                wait_until(lambda: matched_deck(entry, val), f'{mode_name}-{entry}进入服务端', page)
                expect(page.locator('.save-state')).to_have_text('已保存', timeout=15000)
                if entry != '标题': page.get_by_role('button', name=box_name, exact=True).click()
                expect(page.get_by_label('文稿名称' if entry == '标题' else '文字内容', exact=True)).to_have_value(val)
                d1, v1 = get_deck(), version_count()
                record(f'{mode_name}后{entry}进入服务端且只新增一个版本', d1['revision'] == r0 + 1 and v1 == v0 + 1, state=st, revDelta=d1['revision'] - r0, verDelta=v1 - v0)

        for entry, label in (('属性', '属性输入后Escape并失焦和再刷新不提交任何变化'), ('画布', '画布输入后Escape并刷新不提交任何变化')):
            d0, v0 = get_deck(), version_count()
            r0, orig_text, orig_w = d0['revision'], box_el(d0)['text'], round(box_el(d0)['geometry']['width'])
            esc_el = type_unblurred(page, entry, f'{entry}Esc放弃_{nonce}')
            wait_uncommitted(page, f'{entry}Esc前未提交态')
            esc_el.press('Escape')
            if entry == '属性':
                esc_el.blur(); expect(esc_el).to_have_value(orig_text)
                w_el = page.get_by_label('对象width', exact=True); w_el.click(); w_el.fill('777'); w_el.press('Escape'); w_el.blur(); expect(w_el).to_have_value(str(orig_w))
            else: expect(page.get_by_label('画布文字编辑', exact=True)).to_have_count(0)
            expect(page.locator('.save-state')).to_have_text('已保存')
            reload_page(page); page.get_by_role('button', name=box_name, exact=True).click()
            expect(page.get_by_label('文字内容', exact=True)).to_have_value(orig_text)
            d1, v1 = get_deck(), version_count()
            record(label, box_el(d1)['text'] == orig_text and round(box_el(d1)['geometry']['width']) == orig_w and d1['revision'] == r0 and v1 == v0)

        d0, v0 = get_deck(), version_count()
        r0, orig_text, draft_val, tab2_slide = d0['revision'], box_el(d0)['text'], f'跨标签编辑中_{nonce}', f'标签二页面_{nonce}'
        draft_el = type_unblurred(page, '属性', draft_val + '_初稿')
        wait_uncommitted(page, '标签一编辑态')
        page2 = open_page(); draft_el.fill(draft_val)
        s_inp = page2.get_by_label('页面名称', exact=True); s_inp.fill(tab2_slide); s_inp.press('Tab')
        wait_until(lambda: get_deck()['slides'][0]['name'] == tab2_slide, '标签二操作保存', page2)
        page2.get_by_role('button', name='保存文稿', exact=True).click()
        expect(page.locator('.status-version')).to_contain_text(f'版本 {r0 + 1}', timeout=15000)
        d1, v1 = get_deck(), version_count()
        record('同一浏览器其他标签操作不提前提交正在编辑的草稿', box_el(d1)['text'] == orig_text and d1['revision'] == r0 + 1 and v1 == v0 + 1 and draft_el.input_value() == draft_val and uncommitted(save_text(page)))
        page2.close(); draft_el.press('Tab')
        wait_until(lambda: box_el(get_deck())['text'] == draft_val, '标签一草稿后续正常提交', page)
        expect(page.locator('.save-state')).to_have_text('已保存', timeout=15000)

        page.get_by_role('button', name=box_name, exact=True).click()
        prev_text = box_el(get_deck())['text']
        txt_inp = page.get_by_label('文字内容', exact=True); expect(txt_inp).to_have_value(prev_text)
        def offline_queued():
            t = save_text(page)
            return t if (t and t != '已保存' and '编辑' not in t and '保存中' not in t and '待处理' not in t) else None
        try:
            ctx.set_offline(True)
            for step_txt in ('120万', '140万', '160万'):
                txt_inp.click(); txt_inp.fill(step_txt); txt_inp.press('Tab')
                expect(txt_inp).not_to_be_focused()
                wait_until(offline_queued, f'离线Tab提交{step_txt}', page)
            assert box_el(get_deck())['text'] == prev_text
        finally: ctx.set_offline(False)
        wait_until(lambda: box_el(get_deck())['text'] == '160万', '重连提交160万', page)
        expect(page.locator('.save-state')).to_have_text('已保存', timeout=15000); expect(txt_inp).to_have_value('160万')
        record('离线每次Tab提交同字段120万→140万→160万重连得到160万', box_el(get_deck())['text'] == '160万')
        record('全程无浏览器脚本异常', not errors, errors=errors)
        report['ok'] = True; save_report()
    finally:
        save_report()
        for resource in (ctx, browser):
            if resource:
                try: resource.close()
                except Exception: pass
