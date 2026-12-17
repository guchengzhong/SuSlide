import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { pool, transaction } from '../apps/api/src/store.ts';

const control = new pg.Client({ connectionString: process.env.DATABASE_URL });
before(async () => { await control.connect(); });
after(async () => { await pool.end(); await control.end(); });

test('API 连接尊重已配置的压缩方式并根据数据库能力选择默认值', async () => {
  const sql = "SELECT setting,source,enumvals FROM pg_catalog.pg_settings WHERE name='default_toast_compression'";
  const configured = (await control.query(sql)).rows[0];
  const actual = (await pool.query(sql)).rows[0];
  if (!configured) { assert.equal(actual, undefined); return; }
  const useLz4 = configured.source === 'default' && configured.setting === 'pglz' && configured.enumvals.includes('lz4');
  assert.equal(actual.setting, useLz4 ? 'lz4' : configured.setting);
  if (!useLz4) assert.equal(actual.source, configured.source);
});

test('一个已归还的连接被回收后，连接池仍能完成后续查询', async () => {
  const connection = await pool.connect();
  const { rows: [previous] } = await connection.query('SELECT pg_backend_pid() AS pid');
  connection.release();
  const removed = new Promise<boolean>(resolve => { pool.once('remove', () => resolve(true)); });
  // Target only the backend obtained above by this test process.
  assert.ok((await control.query('SELECT pg_terminate_backend($1) AS closed', [previous.pid])).rows[0].closed);
  assert.ok(await Promise.race([removed, delay(5000, false, { ref: false })]));
  const { rows: [next] } = await pool.query('SELECT pg_backend_pid() AS pid');
  assert.notEqual(next.pid, previous.pid);
});

test('事务中的连接被回收时保留原始错误，下一次事务正常提交', async () => {
  const { rows: [holder] } = await control.query('SELECT pg_backend_pid() AS pid');
  await control.query('BEGIN');
  try {
    await control.query('SELECT pg_advisory_xact_lock(71324,$1)', [holder.pid]);
    let announce!: (pid: number) => void;
    const started = new Promise<number>(resolve => { announce = resolve; });
    const writing = transaction(async client => {
      announce((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      await client.query('SELECT pg_advisory_xact_lock(71324,$1)', [holder.pid]);
    });
    const rejected = assert.rejects(writing, (error: Error & { code?: string }) => error.code === '57P01');
    const pid = await started;
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      waiting = (await control.query('SELECT $1=ANY(pg_blocking_pids($2)) AS waiting', [holder.pid, pid])).rows[0].waiting;
      if (!waiting) await delay(10);
    }
    assert.ok(waiting);
    assert.ok((await control.query('SELECT pg_terminate_backend($1) AS closed', [pid])).rows[0].closed);
    await rejected;
  } finally { await control.query('ROLLBACK'); }
  assert.equal(await transaction(async client => (await client.query('SELECT 42 AS answer')).rows[0].answer), 42);
});
