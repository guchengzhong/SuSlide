import { apiBase as base } from './api-base.ts';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';


describe('Agent Connect Protocol', () => {
  const mcpClients: Client[] = [];
  after(async () => {
    await Promise.all(mcpClients.map(c => c.close().catch(() => {})));
  });

  test('端到端 6 位绑定码申请、网页核对、授权与凭证下发全流程', async () => {
    // 1. 为本次配对创建独立所有者。
    const origin = 'http://localhost:5173';
    const account = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ username: 'connect_' + randomUUID().replaceAll('-', ''),
        name: 'Connect test owner', password: randomUUID() })
    });
    assert.equal(account.status, 200);
    const cookie = account.headers.get('set-cookie')!.split(';')[0];
    // 2. 新建该所有者的文稿。
    const deckResponse = await fetch(`${base}/api/decks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
      body: JSON.stringify({ title: 'Connect test deck' })
    });
    assert.equal(deckResponse.status, 200);
    const deck = await deckResponse.json();

    // 3. 客户端发起连接会话
    const deviceSecret = randomUUID();
    const initRes = await fetch(`${base}/api/decks/${deck.id}/connect/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentName: '自动化测试 Agent', deviceSecret })
    });
    assert.equal(initRes.status, 200);
    const session = await initRes.json();
    assert.equal(typeof session.bindingCode, 'string');
    assert.equal(session.bindingCode.length, 6);
    assert.equal(session.status, 'PENDING');
    assert.equal(session.deckId, deck.id);

    // 4. 前端输入绑定码查询
    const inspectRes = await fetch(`${base}/api/connect/inspect/${session.bindingCode}`, {
      headers: { Cookie: cookie, Origin: origin }
    });
    assert.equal(inspectRes.status, 200);
    const inspected = await inspectRes.json();
    assert.equal(inspected.id, session.id);
    assert.equal(inspected.agentName, '自动化测试 Agent');
    assert.equal(inspected.deckTitle, deck.title);
    assert.equal(inspected.status, 'PENDING');

    // 5. 前端批准授权
    const approveRes = await fetch(`${base}/api/connect/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
      body: JSON.stringify({ bindingCode: session.bindingCode })
    });
    assert.equal(approveRes.status, 200);
    const approved = await approveRes.json();
    assert.equal(approved.status, 'READY');

    // 6. 设备端使用 secret 领取凭据 (Claim)
    const claimRes = await fetch(`${base}/api/connect/sessions/${session.id}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceSecret })
    });
    assert.equal(claimRes.status, 200);
    const claimed = await claimRes.json();
    assert.equal(claimed.status, 'CONNECTED');
    assert.ok(claimed.token);

    // 7. 使用领取的 token 连接 MCP
    const mcp = new Client({ name: 'connect-test-agent', version: '1.0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${claimed.token}` } }
    }));
    mcpClients.push(mcp);

    const inspectCall = await mcp.callTool({
      name: 'presentation_inspect',
      arguments: { deckId: deck.id }
    });
    assert.equal(inspectCall.isError, undefined);
    const parsed = JSON.parse((inspectCall.content as any)[0].text);
    assert.equal(parsed.title, deck.title);
  });
});
