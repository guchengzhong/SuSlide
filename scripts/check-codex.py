"""Run the installed Codex client against SuSlide's real MCP tools."""
from pathlib import Path
import json
import os
import signal
import subprocess

root = Path(__file__).resolve().parent.parent
demo = json.loads((root / '.local/codex-demo.json').read_text())
prompt = f'''执行 SuSlide 的真实 MCP 接入验收。只调用 suslide MCP 工具，不使用终端、不读取或修改代码。
目标文稿 deckId={demo['deckId']}，目标页面 slideId={demo['slideId']}，标题对象 objectId={demo['objectId']}。
先使用 presentation_inspect 和 object_get 读取内容与版本，再用 proposal_validate 检查操作，
然后 proposal_create 提交一项 setText 提案，将标题改为“{demo['title']}”。
只改标题，保留其余对象。readSet 使用 object_get 返回的 textDependency，使用唯一 idempotencyKey。
不要批准提案，批准由网页用户操作。最后用 proposal_status 查询状态，并再次 object_get 核查正式标题仍未变化。
最终简要报告 proposalId 和状态。'''
environment = os.environ.copy()
for line in (root / '.env').read_text().splitlines():
    if '=' in line:
        key, value = line.split('=', 1)
        if key in ['SUSLIDE_CODEX_BIN', 'SUSLIDE_CHECK_PROXY']:
            environment.setdefault(key, value)
# This host's noninteractive Bash currently inherits an obsolete gateway proxy.
# Respect the working proxy used for this local integration check only.
if 'SUSLIDE_CHECK_PROXY' in environment:
    for key in ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY']:
        environment[key] = environment['SUSLIDE_CHECK_PROXY']
with (root / '.local/codex-check.jsonl').open('w') as log:
    process = subprocess.Popen([
        environment.get('SUSLIDE_CODEX_BIN', 'codex'), '-p', 'suslide-local', 'exec', '--ephemeral', '-s', 'read-only',
        '-C', str(root), '--json', '-o', str(root / '.local/codex-check-final.txt'), prompt,
    ], env=environment, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    try:
        result = process.wait(timeout=180)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()
        result = 124
        print('Codex model invocation timed out; subprocess group stopped')
print('Codex integration exit code:', result)
raise SystemExit(result)
