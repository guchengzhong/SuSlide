#!/usr/bin/env node
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
if (process.argv.includes('--help')) { console.log('--ignore-user-config --ignore-rules --ephemeral --strict-config'); process.exit(0); }
let prompt = ''; for await (const chunk of process.stdin) prompt += chunk;
const deckId = prompt.match(/目标 deckId=([a-zA-Z0-9_]+)/)?.[1], contextId = prompt.match(/contextId=(context_[a-zA-Z0-9]+)/)?.[1];
const mode = prompt.match(/FIXTURE_MODE=([a-z]+)/)?.[1] ?? 'complete';
const arg = process.argv.find(v => v.startsWith('mcp_servers.suslide_task.url=')), url = JSON.parse(arg.slice(arg.indexOf('=') + 1));
const emit = value => console.log(JSON.stringify(value));
const client = new Client({ name: 'stream-process-fixture', version: '1.0' });
try {
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: 'Bearer ' + process.env.SUSLIDE_TASK_TOKEN } } }));
  async function call(name, args) { const result = await client.callTool({ name, arguments: args }); emit({ type: 'item.completed', item: { type: 'mcp_tool_call', server: 'suslide_task', tool: name } }); const data = JSON.parse(result.content.find(c => c.type === 'text').text); if (result.isError) throw Error(data.message); return data; }
  let state = await call('draft_begin', { deckId, contextId, title: 'Streaming process fixture', idempotencyKey: 'begin_' + contextId });
  const draftId = state.draftId, inspect = await call('presentation_inspect', { deckId, draftId });
  const objects = inspect.objects.filter(o => o.type === 'text').slice(0, 2);
  for (const [index, object] of objects.entries()) {
    const detail = await call('object_get', { deckId, draftId, slideId: object.slideId, objectId: object.objectId });
    state = await call('draft_update', { deckId, draftId, expectedVersion: state.version, idempotencyKey: `step_${index}`, label: `真实更新第 ${index + 1} 组`, readSet: [detail.textDependency], ops: [{ type: 'setText', slideId: object.slideId, objectId: object.objectId, text: `Live group ${index + 1}` }] });
    if (index === 0) {
      emit({ type: 'fixture.first_step', draftId, version: state.version });
      if (mode === 'hang') { await new Promise(() => setInterval(() => {}, 1000)); }
      if (mode === 'unfinished') break;
    }
  }
  if (mode !== 'unfinished') {
    state = await call('draft_update', { deckId, draftId, expectedVersion: state.version, idempotencyKey: 'check', phase: 'checking', label: '核对两组修改' });
    await call('draft_finish', { deckId, draftId, expectedVersion: state.version, idempotencyKey: 'finish' });
  }
  emit({ type: 'item.completed', item: { type: 'agent_message', text: '增量草稿处理完成' } }); emit({ type: 'turn.completed' });
} catch (e) { emit({ type: 'turn.failed', error: { message: e.message } }); process.exitCode = 1; }
finally { await client.close(); }
