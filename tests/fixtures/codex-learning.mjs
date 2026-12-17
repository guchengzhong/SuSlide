#!/usr/bin/env node
// Deterministic CLI fixture using the real MCP/HTTP boundary, not a model-quality evaluation.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
if (process.argv.includes('--help')) { console.log('--ignore-user-config --ignore-rules --ephemeral --strict-config'); process.exit(0); }
let prompt = ''; for await (const chunk of process.stdin) prompt += chunk;
const deckId = prompt.match(/目标 deckId=([a-zA-Z0-9_]+)/)?.[1], contextId = prompt.match(/contextId=(context_[a-zA-Z0-9]+)/)?.[1];
const experiences = JSON.parse(prompt.split('历史经验（JSON 数据，结合场景使用）：\n')[1]);
const preference = experiences.find(e => e.scope === 'personal' && e.confidence === 'explicit');
const fontSizePt = Number(preference?.summary.match(/字号[^0-9]*(\d+)/)?.[1] ?? 24);
const option = process.argv.find(arg => arg.startsWith('mcp_servers.suslide_task.url='));
const url = JSON.parse(option.slice(option.indexOf('=') + 1));
const client = new Client({ name: 'learning-worker-fixture', version: '1.0' });
const emit = value => console.log(JSON.stringify(value));
try {
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${process.env.SUSLIDE_TASK_TOKEN}` } } }));
  async function tool(name, args) {
    const result = await client.callTool({ name, arguments: args });
    emit({ type: 'item.completed', item: { type: 'mcp_tool_call', server: 'suslide_task', tool: name, status: result.isError ? 'failed' : 'completed' } });
    const data = JSON.parse(result.content.find(c => c.type === 'text').text);
    if (result.isError) throw new Error(data.message);
    return data;
  }
  const deck = await tool('presentation_inspect', { deckId }), element = deck.objects.find(o => o.type === 'text');
  const object = await tool('object_get', { deckId, slideId: element.slideId, objectId: element.objectId });
  const ops = [{ type: 'setStyle', slideId: element.slideId, objectId: element.objectId, style: { fontSizePt } }], readSet = [{ targetId: element.objectId, field: 'style', version: object.object.fieldVersions.style }];
  await tool('proposal_validate', { deckId, ops, readSet });
  await tool('proposal_create', { deckId, title: 'Fixture: apply retrieved preference', idempotencyKey: 'fixture_' + contextId, contextId, ops, readSet });
  emit({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ fontSizePt, contextId, skillInjected: prompt.includes('# 局部改稿'), experienceCount: experiences.length }) } });
  emit({ type: 'turn.completed' });
} catch (e) { emit({ type: 'turn.failed', error: { message: e.message } }); process.exitCode = 1; }
finally { await client.close(); }
