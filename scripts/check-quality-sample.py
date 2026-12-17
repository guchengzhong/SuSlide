"""Read-only browser review of the quality experiment copy already created by check-quality-live."""
from browser_session import editor_context
from pathlib import Path
import json
from playwright.sync_api import sync_playwright, expect

root=Path(__file__).resolve().parent.parent
output=root/'.local'/'quality'
result=json.loads((output/'wuhan-current.json').read_text())
record=result['cases'][0]
deck_id=record['deckId']
with sync_playwright() as pw:
    paths=sorted((Path.home()/'.cache/ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
    browser=pw.chromium.launch(executable_path=str(paths[-1]),args=['--no-sandbox']) if paths else pw.chromium.launch()
    context=editor_context(browser,viewport={'width':1440,'height':1000})
    access=context.request.get('http://localhost:5173/api/decks/'+deck_id+'/access').json()
    initial=context.request.get('http://localhost:5173/api/decks/'+deck_id).json()
    context.add_init_script(f'localStorage.setItem("mappt.deck.local-editor",{json.dumps(deck_id)});localStorage.setItem("mappt.workspace.local-editor",{json.dumps(access["workspaceId"])});localStorage.setItem("mappt.autoApprove.local-editor.{deck_id}","false");')
    page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto('http://localhost:5173',wait_until='networkidle')
    expect(page.get_by_label('文稿名称')).to_have_value(initial['title'])
    page.get_by_role('button',name='Agent 工作区',exact=True).click()
    page.locator('.quality-panel > summary').click()
    expect(page.get_by_label('历史诊断')).to_have_value(record['reportId'])
    page.get_by_role('button',name='对比修复草稿',exact=True).click()
    comparison=page.get_by_label('质量前后对比');expect(comparison).to_contain_text('已解决 9 · 仍有 0 · 新增 0')
    expect(comparison).to_contain_text('文字、数据和对象结构保留')
    page.wait_for_function('Array.from(document.querySelectorAll(".quality-previews img")).every(i=>i.complete&&i.naturalWidth>0)')
    comparison.scroll_into_view_if_needed();page.screenshot(path=str(output/'wuhan-comparison.png'))
    page.get_by_role('button',name='查看修复草稿',exact=True).click()
    expect(page.locator('.canvas-mode')).to_contain_text('草稿预览')
    page.screenshot(path=str(output/'wuhan-draft.png'))
    copy=context.request.get('http://localhost:5173/api/decks/'+deck_id).json()
    assert copy['revision']==initial['revision'], 'Read-only review must not apply the copy draft'
    assert not errors,errors
    (output/'wuhan-browser.json').write_text(json.dumps({'deckId':deck_id,'formalRevision':copy['revision'],'comparison':'9 resolved / 0 remaining / 0 introduced'},indent=2))
    browser.close()
print('Wuhan copy comparison and draft preview verified; formal copy revision:',copy['revision'])
