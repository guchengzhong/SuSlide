import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { endpoint, openTurnBridge, serve } from './agent-link.mjs';

async function fixture(t, handler) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(handler(JSON.parse(body), req)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

test('接入地址仅允许本地 HTTP 与 HTTPS 服务根地址', () => {
  assert.equal(endpoint('http://localhost:3001/'), 'http://localhost:3001');
  assert.equal(endpoint('https://example.org'), 'https://example.org');
  for (const url of ['http://example.org', 'https://user@example.org', 'http://localhost/other', 'https://example.org/?secret=1']) {
    assert.throws(() => endpoint(url));
  }
});

test('本轮 MCP 代理过滤工具并拒绝浏览器跨域、猜测路径与未开放调用', async t => {
  const calls = [];
  const origin = await fixture(t, (body, req) => {
    calls.push([req.url, req.headers.authorization, body.method]);
    return { result: { tools: [{name:'presentation_inspect'}, {name:'admin_only'}] } };
  });
  const bridge = await openTurnBridge(origin, 'turn-key', new AbortController().signal);
  t.after(() => bridge.close());
  const post = (msg, headers={}, url=bridge.url) => fetch(url, { method:'POST', headers, body:JSON.stringify(msg) });
  const list = {method:'tools/list'};
  assert.equal((await post(list, {origin:'http://localhost'})).status, 403);
  assert.equal((await post(list, {}, bridge.url + 'x')).status, 403);
  assert.equal((await post({ method:'tools/call', params:{name:'admin_only'} })).status, 403);
  const reply = await (await post(list)).json();
  await bridge.mcpReady;
  assert.deepEqual(reply.result.tools, [{name:'presentation_inspect'}]);
  assert.deepEqual(calls, [['/mcp','Bearer turn-key','tools/list']]);
});

test('连接一次领取一轮，提交结果不包含图片或凭据，退出通知服务端', async t => {
  const stop = new AbortController();
  const events = [];
  const job = { taskId:'first', leaseId:'lease', prompt:'看图', token:'turn-key', images:[{data:'abc'}] };
  const url = await fixture(t, body => {
    events.push(body);
    if (body.action === 'complete') stop.abort();
    return body.action === 'poll' ? {job} : {ok:true};
  });
  await serve({url, deckId:'deck', token:'inbox-key', cli:'codex'}, stop.signal, async (_, claimed) => {
    assert.deepEqual(claimed, job);
    return '已完成';
  });
  assert.deepEqual(events.map(e => e.action), ['poll','complete','disconnect']);
  assert.equal(events[1].summary, '已完成');
  assert.doesNotMatch(JSON.stringify(events), /turn-key|inbox-key|images/);
});
