import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api, ApiError, submitHubTurn } from './api.ts';
import {
  classifyWorkerVisualStatus, composerConnectionStatus, formatWorkerStatusText,
  workerNeedsDirectResume, canManageWorker, composerEnterAction, isWorkerSelectableForThread, type HubWorker,
} from './agentHubModel.ts';

const agent: HubWorker = {
  id: 'agy', name: 'AGY', cli: 'agy', sessionMode: 'direct', slideIds: null,
  busy: true, online: false, activeTaskId: 'active',
};
const running = { id: 'active', workerId: agent.id, status: 'running' as const };

test('运行轮次短暂失联时等待重连，其他任务的在线状态独立', () => {
  const other = { ...agent, id: 'other', activeTaskId: 'second', online: true };
  const workers = [agent, other];
  assert.equal(composerConnectionStatus(workers, running).label, '等待重连');
  assert.equal(composerConnectionStatus(workers, { ...running, workerId: 'other', id: 'second' }).label, '执行中');
  assert.equal(classifyWorkerVisualStatus(agent).needsResume, false);
  assert.equal(workerNeedsDirectResume(agent), false);
  assert.equal(composerConnectionStatus([{ ...agent, online: true }], running).label, '执行中');
});

test('已停等的连接仅在管理页提供恢复提示，对话区和分配器仅显示状态', () => {
  for (const delivery of ['resume', 'waiting', 'notified'] as const) {
    const parked = { ...agent, activeTaskId: undefined, delivery, busy: false };
    assert.equal(classifyWorkerVisualStatus(parked).needsResume, true);
    assert.equal(composerConnectionStatus([parked], { ...running, status: 'queued' }).label, '离线');
    assert.equal(formatWorkerStatusText(parked), '离线');
  }
});

test('空响应、截断 JSON 和错配回执不能确认发送，重试复用同一编号及附件', async t => {
  const payload = { execution: 'external' as const, idempotencyKey: 'send1', threadId: 'thread', prompt: '修改封面', scope: { kind: 'deck' as const }, images: [{ name: 'image.png', data: 'test' }] };
  const accepted = { id: 't1', deckId: 'deck', threadId: 'thread', requestKey: 'send1', status: 'queued' };
  const attempts: string[] = [];
  const responses = ['', '{"id":', 'null', '{}', JSON.stringify({ ...accepted, requestKey: 'wrong' }), JSON.stringify(accepted)];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    attempts.push(String(init.body));
    return new Response(responses.shift(), { status: 200 });
  });
  for (let i = 0; i < 5; i++) await assert.rejects(submitHubTurn('deck', payload), /未能确认任务/);
  assert.deepEqual(await submitHubTurn('deck', payload), accepted);
  assert.deepEqual(attempts, Array(6).fill(JSON.stringify(payload)));
});

test('HTTP 错误保留状态，非法 JSON 使用可读中文提示', async t => {
  const responses = [new Response('', { status: 502 }), Response.json({ message: '权限不足' }, { status: 403 })];
  t.mock.method(globalThis, 'fetch', async () => responses.shift()!);
  await assert.rejects(api('/api/decks'), e => e instanceof ApiError && e.status === 502 && /服务响应不完整/.test(e.message));
  await assert.rejects(api('/api/decks'), e => e instanceof ApiError && e.status === 403 && e.message === '权限不足');
});

test('聊天 Enter 发送，修饰键换行，输入法和长按不发消息', () => {
  const key = { key: 'Enter', keyCode: 13, repeat: false, isComposing: false, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false };
  assert.equal(composerEnterAction(key), 'send');
  for (const modifier of ['ctrlKey', 'shiftKey', 'metaKey']) {
    assert.equal(composerEnterAction({ ...key, [modifier]: true }), 'newline');
  }
  assert.equal(composerEnterAction({ ...key, repeat: true }), 'ignore');
  for (const override of [{ isComposing: true }, { keyCode: 229 }, { altKey: true }, { key: 'A' }]) {
    assert.equal(composerEnterAction({ ...key, ...override }), 'native');
  }
});

test('可指派共享会话但不能管理，显式可用状态优先于历史绑定', () => {
  const shared = { ...agent, shared: true, canManage: false, availableForTask: true };
  assert.equal(canManageWorker(shared), false);
  assert.equal(canManageWorker({ shared: true, canManage: true }), false);
  assert.equal(canManageWorker(agent), true);
  assert.equal(isWorkerSelectableForThread(shared, null), true);
  assert.equal(isWorkerSelectableForThread({ ...shared, availableForTask: false }, 'other'), false);
  assert.equal(isWorkerSelectableForThread({ ...agent, boundThreadId: 'old', availableForTask: true }, 'new'), true);
  assert.equal(isWorkerSelectableForThread({ ...agent, boundThreadId: 'old', availableForTask: false }, 'old'), true);
  assert.equal(isWorkerSelectableForThread({ ...agent, boundThreadId: 'old' }, 'new'), false);
});
