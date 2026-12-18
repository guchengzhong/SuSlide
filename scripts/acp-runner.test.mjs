import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:http';
import { runAcp } from './acp-runner.mjs';

// Standalone peer runs in its own temporary directory, without real CLI credentials.
async function peer() {
  const { createInterface } = await import('node:readline');
  const { appendFileSync } = await import('node:fs');
  const { spawn } = await import('node:child_process');
  const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  const mode = process.env.CASE;
  const update = (sessionUpdate, text, sessionId = 'one') =>
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } } });
  const complete = () => {
    update('agent_thought_chunk', 'never-print');
    update('agent_message_chunk', 'other-session', 'two');
    update('tool_call', 'not-a-message');
    update('agent_message_chunk', '已经');
    update('agent_message_chunk', '完成');
    send({ id: 3, result: { stopReason: 'end_turn' } });
  };
  for await (const line of createInterface({ input: process.stdin })) {
    const msg = JSON.parse(line);
    appendFileSync('log', JSON.stringify(msg) + '\n');
    const { id, method } = msg;
    if (method === 'initialize') {
      appendFileSync('log', JSON.stringify({ args: process.argv.slice(2), config: process.env.OPENCODE_CONFIG_CONTENT }) + '\n');
      if (mode === 'malformed') { process.stdout.write('secret bad data\n'); continue; }
      if (mode === 'exit') { console.error('secret stderr'); process.exit(1); }
      send({ id, result: { protocolVersion: 1, agentCapabilities: {
        promptCapabilities: { image: mode !== 'no-image' }, mcpCapabilities: { http: mode !== 'no-http' },
      } } });
    } else if (method === 'session/new') {
      if (mode === 'auth') send({ id, error: { code: -32000, message: 'secret token' } });
      else send({ id, result: { sessionId: 'one' } });
    } else if (method === 'session/prompt') {
      if (mode === 'relay' || mode === 'forbidden') {
        const first = msg.params.prompt[0].text;
        const suSlide = first.match(/"suSlide":"([^"]+)"/)?.[1];
        update('agent_message_chunk', id === 3
          ? JSON.stringify({suSlide, name:mode === 'relay' ? 'read' : 'shell', arguments:{deckId:'deck'}})
          : msg.params.prompt[1].text);
        send({ id, result: { stopReason: 'end_turn' } });
      } else if (mode === 'abort') {
        spawn(process.execPath, ['-e', 'setTimeout(() => require("fs").writeFileSync("escaped", "x"), 650)'], { stdio: 'ignore' });
        appendFileSync('ready', 'ready');
      } else if (mode === 'command' || mode === 'command-no-text') {
        send({ id: 9, method: 'session/request_permission', params: { sessionId: 'one',
          toolCall: { kind: 'execute', name: 'run_command', title: 'suslide_task_read' },
          options: [{ kind: 'allow_once', optionId: 'ok' }, { kind: 'reject_once', optionId: 'deny' }] } });
      } else if (mode === 'permissions') {
        const call = { kind: 'other', title: 'suslide_task', _meta: { mcp: { serverName: 'suslide_task', toolName: 'read' } } };
        for (const [i, toolCall] of [call, { ...call, kind: 'execute' }, { ...call, _meta: null },
          { ...call, _meta: { mcp: { serverName: 'suslide_task', toolName: 'unknown' } } }].entries()) {
          send({ id: i + 4, method: 'session/request_permission', params: { sessionId: 'one', toolCall,
            options: [{ kind: 'allow_always', optionId: 'always' }, { kind: 'allow_once', optionId: 'once' }] } });
        }
        send({ id: 8, method: 'terminal/create', params: {} });
      } else if (mode === 'secret') {
        update('agent_message_chunk', 'private-');
        update('agent_message_chunk', 'value http://127.0.0.1:9898/session-key Bearer abc');
        send({ id, result: { stopReason: 'end_turn' } });
      } else if (mode === 'limited') {
        update('agent_message_chunk', 'incomplete');
        send({ id, result: { stopReason: 'max_tokens' } });
      } else complete();
    } else if (id === 8) complete();
    else if (id === 9) {
      if (mode === 'command-no-text') send({ id: 3, result: { stopReason: 'end_turn' } });
      else complete();
    }
  }
}

async function fixture(t, mode = 'ok') {
  const cwd = await mkdtemp(join(tmpdir(), 'suslide-acp-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const binary = join(cwd, 'peer.mjs');
  await writeFile(binary, '#!/usr/bin/env node\n(' + peer.toString() + ')();', { mode: 0o700 });
  return {
    inputs: { binary, cwd, cli: 'agy', prompt: '按图编辑', mcpUrl: 'http://127.0.0.1:9898/session-key',
      env: { PATH: process.env.PATH, CASE: mode, API_KEY: 'private-value' }, signal: AbortSignal.timeout(5000) },
    log: async () => (await readFile(join(cwd, 'log'), 'utf8')).trim().split('\n').map(row => JSON.parse(row)),
  };
}

for (const cli of ['agy', 'opencode']) test(cli + ' 仅提交任务代理和图片，只返回本会话可见文字', async t => {
  const { inputs, log } = await fixture(t);
  const images = [{ name: '图一', mime: 'image/png', data: 'YWJj' }, { name: '图二', mime: 'image/jpeg', data: 'ZGVm' }];
  const progress = [];
  assert.equal(await runAcp({ ...inputs, cli, images, onProgress: msg => progress.push(msg) }), '已经完成');
  assert.equal(progress.length, 1);
  const [init, options, session, request] = await log();
  assert.equal(init.method, 'initialize');
  assert.equal(options.args[0], 'acp');
  assert.deepEqual(session.params, { cwd: inputs.cwd,
    mcpServers: cli === 'agy' ? [{ type: 'http', name: 'suslide_task', url: inputs.mcpUrl, headers: [] }] : [] });
  const [first, ...attachments] = request.params.prompt;
  assert.equal(first.type, 'text');
  if (cli === 'agy') {
    assert.match(first.text, /禁止请求 run_command/);
    assert.ok(first.text.endsWith(inputs.prompt));
  } else assert.equal(first.text, inputs.prompt);
  assert.deepEqual(attachments, images.map(({ mime, data }) => ({ type: 'image', mimeType: mime, data })));
  if (cli === 'opencode') {
    const config = JSON.parse(options.config);
    assert.equal(config.permission['*'], 'deny');
    assert.equal(config.permission.execute, undefined);
    assert.deepEqual(config.mcp, { suslide_task: { type: 'remote', url: inputs.mcpUrl, enabled: true, oauth: false, codemode: false } });
  }
  else assert.ok(options.args.includes('--sandbox'));
});

test('OpenCode 在 MCP 工具清单尚未返回时取消，不发送提示词', async t => {
  const { inputs, log } = await fixture(t);
  const controller = new AbortController();
  const pending = runAcp({ ...inputs, cli: 'opencode', mcpReady: new Promise(() => {}), signal: controller.signal });
  await delay(800);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  const requests = await log();
  assert.ok(requests.some(m => m.method === 'session/new'));
  assert.ok(!requests.some(m => m.method === 'session/prompt'));
});

test('无图片或代理能力时不得发送任务', async t => {
  for (const [mode, pattern] of [['no-image', /图片输入/], ['no-http', /HTTP MCP/]]) {
    const { inputs, log } = await fixture(t, mode);
    await assert.rejects(runAcp({ ...inputs, images: [{ mime: 'image/png', data: 'YWJj' }] }), pattern);
    assert.ok(!(await log()).some(m => m.method === 'session/new'));
  }
});

test('权限只接受有结构化标识的已注册工具单次授权，拒绝代码执行与伪造标题', async t => {
  for (const names of [[], ['read']]) {
    const { inputs, log } = await fixture(t, 'permissions');
    assert.equal(await runAcp({ ...inputs, toolNames: names }), '已经完成');
    const replies = (await log()).filter(m => m.id >= 4);
    assert.deepEqual(replies[0].result.outcome, names.length ? { outcome: 'selected', optionId: 'once' } : { outcome: 'cancelled' });
    assert.ok(replies.slice(1, 4).every(r => r.result.outcome.outcome === 'cancelled'));
    assert.equal(replies[4].error.code, -32601);
  }
});

test('agy 的 run_command 仅拒绝本次权限，不误取消识图回答，空回复可区分权限拒绝', async t => {
  for (const mode of ['command', 'command-no-text']) {
    const { inputs, log } = await fixture(t, mode);
    const task = runAcp({ ...inputs, toolNames: ['read'], images: [{ mime: 'image/png', data: 'YWJj' }] });
    if (mode === 'command') assert.equal(await task, '已经完成');
    else await assert.rejects(task, { code: 'ACP_PERMISSION_REJECTED' });
    assert.deepEqual((await log()).find(entry => entry.id === 9).result.outcome, { outcome: 'selected', optionId: 'deny' });
  }
});

test('不返回凭证、错误原文、未完成的输出或标准错误流', async t => {
  const { inputs } = await fixture(t, 'secret');
  assert.equal(await runAcp(inputs), '[已隐藏] [已隐藏] [已隐藏]');
  for (const mode of ['auth', 'malformed', 'exit', 'limited']) {
    const f = await fixture(t, mode);
    await assert.rejects(runAcp(f.inputs), e => !/secret|incomplete/.test(e.message) && e.name === 'Error');
  }
  await assert.rejects(runAcp({ ...inputs, mcpUrl: 'https://example.org' }), /本机/);
});

test('取消终止整个进程组，预先取消不启动', async t => {
  const { inputs } = await fixture(t, 'abort');
  const controller = new AbortController();
  const promise = runAcp({ ...inputs, signal: controller.signal });
  for (let i = 0; i < 100; ++i) {
    if (await access(join(inputs.cwd, 'ready')).then(() => true, () => false)) break;
    await delay(15);
  }
  await access(join(inputs.cwd, 'ready'));
  controller.abort();
  await assert.rejects(promise, { name: 'AbortError' });
  await assert.rejects(runAcp({ ...inputs, signal: controller.signal }), { name: 'AbortError' });
  await delay(850);
  await assert.rejects(access(join(inputs.cwd, 'escaped')), { code: 'ENOENT' });
});

// Opt-in CLI smoke test. Both the model and MCP are loopback mocks. No account or API key is needed.
test('OpenCode 真实 ACP 使用延迟加载的大工具列表调用本地 MCP', { skip: !process.env.SUSLIDE_TEST_OPENCODE }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'suslide-opencode-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const names = ['presentation_inspect', ...Array.from({ length: 71 }, (_, i) => 'test_' + i)];
  const ready = Promise.withResolvers();
  let offered, called, received;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    let data = '';
    for await (const part of req) data += part;
    const request = JSON.parse(data);
    if (req.url === '/mcp') {
      const { id, method, params } = request;
      if (id == null) { res.writeHead(202).end(); return; }
      let result;
      if (method === 'initialize') result = { protocolVersion: params.protocolVersion, serverInfo: { name: 'mock', version: '1' }, capabilities: { tools: {} } };
      if (method === 'tools/list') {
        await delay(700);
        result = { tools: names.map(name => ({ name, description: 'task '.repeat(400),
          inputSchema: { type: 'object', properties: { deckId: { type: 'string' } } } })) };
      }
      if (method === 'tools/call') {
        called = params.name;
        result = { content: [{ type: 'text', text: 'example-123' }] };
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
      if (method === 'tools/list') ready.resolve();
      return;
    }
    const tools = request.tools?.map(tool => tool.function.name) ?? [];
    const name = 'suslide_task_presentation_inspect';
    const useTool = tools.includes(name) && !offered;
    if (tools.length) offered ??= tools;
    if (data.includes('example-123')) received = true;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish_reason) => res.write('data: ' + JSON.stringify({
      id: 'chatcmpl-test', model: request.model, object: 'chat.completion.chunk', created: 1700000000,
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n');
    send(useTool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_xyz', type: 'function',
      function: { name, arguments: '{"deckId":"test"}' } }] } : { role: 'assistant', content: 'complete' }, null);
    send({}, useTool ? 'tool_calls' : 'stop');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = 'http://127.0.0.1:' + server.address().port;
  const config = { model: 'mock/local', small_model: 'mock/local', enabled_providers: ['mock'], provider: {
    mock: { npm: '@ai-sdk/openai-compatible', name: 'Local mock', options: { baseURL: url + '/v1', apiKey: 'fake' },
      models: { local: { name: 'local', tool_call: true, limit: { context: 128000, output: 4096 } } } },
  } };
  const env = { PATH: '/usr/bin:/bin', HOME: cwd, USER: 'test', LANG: 'C.UTF-8', TMPDIR: cwd,
    XDG_CONFIG_HOME: cwd, XDG_CACHE_HOME: cwd, XDG_DATA_HOME: cwd, XDG_STATE_HOME: cwd,
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost',
    OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_CONFIG_CONTENT: JSON.stringify(config) };
  const result = await runAcp({ cli: 'opencode', binary: process.env.SUSLIDE_TEST_OPENCODE, cwd, env,
    prompt: 'inspect test', mcpUrl: url + '/mcp', toolNames: names, mcpReady: ready.promise, signal: AbortSignal.timeout(15000) });
  assert.equal(result, 'complete');
  assert.equal(called, names[0]);
  assert.ok(received);
  assert.ok(names.every(n => offered.includes('suslide_task_' + n)));
  assert.ok(['execute', 'read', 'write', 'edit', 'shell'].every(n => !offered.includes(n)));
});

test('agy 在同一 ACP 会话转发已授权的调用，拒绝未列入本轮的工具', async t => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    calls.push(JSON.parse(raw));
    res.end(JSON.stringify({result:{content:[{type:'text',text:'读取成功'}]}}));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {server.close();server.closeAllConnections();});
  const opts = {mcpUrl:'http://127.0.0.1:' + server.address().port + '/mcp', toolNames:['read']};
  const {inputs} = await fixture(t, 'relay');
  assert.equal(await runAcp({...inputs, ...opts}), '读取成功');
  const denied = await fixture(t, 'forbidden');
  await assert.rejects(runAcp({...denied.inputs, ...opts}), /无法调用/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'tools/call');
  assert.deepEqual(calls[0].params, {name:'read',arguments:{deckId:'deck'}});
});
