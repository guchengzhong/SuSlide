"""Private local-owner session for existing isolated editor/browser fixtures."""
from pathlib import Path

def editor_context(browser, **options):
    root = Path(__file__).resolve().parent.parent
    env = dict(line.split('=', 1) for line in (root / '.env').read_text().splitlines() if '=' in line)
    context = browser.new_context(**options)
    for origin in ['http://localhost:5173', 'http://127.0.0.1:5173']:
        response = context.request.post(origin + '/api/auth/local-session', headers={'Authorization': 'Bearer ' + env['MAPPT_EDITOR_TOKEN']}, data={})
        assert response.ok, 'Could not create a private local editor test session'
    return context
