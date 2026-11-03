import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const base = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;

describe('Agent Connect Protocol', () => {
  const mcpClients: Client[] = [];
  after(async () => {
    await Promise.all(mcpClients.map(c => c.close().catch(() => {})));
  });

  test('端到端 6 位绑定码申请、网页核对、授权与凭证下发全流程', async () => {
    // 1. 获取所有者登录凭据
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' },
      body: JSON.stringify({ username: 'local-owner', password: 'Gj1212..' })
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie')!.split(';')[0];

    // 2. 获取测试文稿
    const decksRes = await fetch(`${base}/api/decks`, {
      headers: { Cookie: cookie, Origin: 'http://localhost:5173' }
    });
    const { decks } = await decksRes.json();
    assert.ok(decks.length > 0);
    const deck = decks[0];

    // 3. 客户端发起连接会话
    const deviceSecret = 'secret_test_device_token_987654321';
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
      headers: { Cookie: cookie, Origin: 'http://localhost:5173' }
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
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:5173' },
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
