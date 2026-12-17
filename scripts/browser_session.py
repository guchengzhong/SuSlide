"""Private local-owner session for existing isolated editor/browser fixtures."""
from pathlib import Path

def editor_context(browser, **options):
    root = Path(__file__).resolve().parent.parent
    env = dict(line.split('=', 1) for line in (root / '.env').read_text().splitlines() if '=' in line)
    context = browser.new_context(**options)
    for origin in ['http://localhost:5173', 'http://127.0.0.1:5173']:
        response = context.request.post(origin + '/api/auth/local-session', headers={'Authorization': 'Bearer ' + env['SUSLIDE_EDITOR_TOKEN']}, data={})
        assert response.ok, 'Could not create a private local editor test session'
    return context


def pending_edits(page, user_id='local-editor'):
    return page.evaluate('''user => {
      const prefix = 'mappt.pending.v2.' + encodeURIComponent(user) + ':edit:';
      return Object.keys(localStorage).filter(key => key.startsWith(prefix))
        .map(key => JSON.parse(localStorage.getItem(key)));
    }''', user_id)


def enable_draft_follow(page):
    button = page.get_by_role('button', name='跟随实时草稿', exact=True)
    if button.get_attribute('aria-pressed') != 'true':
        button.click()
