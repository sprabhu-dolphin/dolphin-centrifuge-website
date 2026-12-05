import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { mcpClientKind, takeMcpCallerSlot } from './form-guard.js';
import worker from './index.js';

function meterDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./schema-usage-meter-v1.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...args), meta: { rows_read: 1 } }),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => { db.prepare(sql).run(...args); return { meta: {} }; },
  });
  return { db, binding: { prepare: (sql) => stmt(sql) } };
}

const A = '0123456789abcdef';
const B = 'fedcba9876543210';
const req = (client) => new Request('https://x/', { headers: client === undefined ? {} : { 'X-Dolphin-MCP-Client': client } });

test('per caller: the 4th quote from caller A is refused, caller B is still accepted', async () => {
  const { binding } = meterDb(); const env = { DB: binding };
  const t = Date.UTC(2026, 11, 5, 12);
  for (let i = 0; i < 3; i++) assert.equal(await takeMcpCallerSlot(env, req(A), t), 'ok');
  assert.equal(await takeMcpCallerSlot(env, req(A), t), 'over');
  assert.equal(await takeMcpCallerSlot(env, req(B), t), 'ok');
  assert.equal(await takeMcpCallerSlot(env, req(A), t + 86400000), 'ok', 'next UTC day starts again');
});

test('per caller: missing or malformed header shares the unknown bucket', async () => {
  assert.equal(mcpClientKind(req(undefined)), 'mcpq:unknown');
  assert.equal(mcpClientKind(req('unknown')), 'mcpq:unknown');
  assert.equal(mcpClientKind(req('203.0.113.7')), 'mcpq:unknown');
  assert.equal(mcpClientKind(req(A)), `mcpq:${A}`);
  const { binding } = meterDb(); const env = { DB: binding };
  assert.equal(await takeMcpCallerSlot(env, req(undefined)), 'ok');
  assert.equal(await takeMcpCallerSlot(env, req('garbage')), 'ok');
  assert.equal(await takeMcpCallerSlot(env, req('unknown')), 'ok');
  assert.equal(await takeMcpCallerSlot(env, req(undefined)), 'over');
});

test('per caller: D1 down answers unknown (the form then fails closed with 503)', async () => {
  const broken = { prepare: () => ({ bind: () => ({ all: async () => { throw new Error('D1 down'); } }) }) };
  assert.equal(await takeMcpCallerSlot({ DB: broken }, req(A)), 'unknown');
});

test('form post: caller over its 3 gets 429 before any submissions query; nothing else is written', async () => {
  const { db, binding } = meterDb();
  const sqls = [];
  const spy = { prepare: (sql) => { sqls.push(sql); return binding.prepare(sql); } };
  const day = new Date().toISOString().slice(0, 10);
  db.prepare('INSERT INTO usage_meter (day, kind, rows_written, requests) VALUES (?, ?, 3, 3)').run(day, `mcpq:${A}`);
  const key = 'test-mcp-key';
  const res = await worker.fetch(new Request('https://forms.example/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Dolphin-MCP-Key': key, 'X-Dolphin-MCP-Client': A },
    body: JSON.stringify({ first_name: 'Test' }),
  }), { DB: spy, MCP_SUBMIT_KEY: key }, { waitUntil() {} });
  assert.equal(res.status, 429);
  const body = await res.json();
  assert.equal(body.success, false);
  assert.match(body.error, /sales@dolphincentrifuge\.com/);
  assert.match(body.error, /\(248\) 522-2573/);
  assert.equal(sqls.some((s) => /submissions/.test(s)), false);
  assert.equal(db.prepare('SELECT rows_written FROM usage_meter WHERE kind = ?').get(`mcpq:${A}`).rows_written, 3);
});

test('cron: the read meter settles after the scheduled work, not before', async () => {
  const sqls = [];
  const fakeDb = {
    prepare: (sql) => {
      const s = {
        bind: () => s,
        all: async () => { sqls.push(sql); return { results: [], meta: { rows_read: 500 } }; },
        first: async () => { sqls.push(sql); return null; },
        run: async () => { sqls.push(sql); return { meta: { rows_read: 500 } }; },
      };
      return s;
    },
    batch: async (list) => list.map(() => ({ results: [], meta: { rows_read: 500 } })),
  };
  const waits = [];
  const ctx = { waitUntil: (p) => { waits.push(Promise.resolve(p).catch(() => {})); } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}', { status: 200 }); // offline: no email or API leaves the test
  try {
    try { await worker.scheduled({ cron: '0 13 * * *', scheduledTime: Date.now() }, { DB: fakeDb }, ctx); } catch { /* work may fail on fakes */ }
    for (let i = 0; i < waits.length; i++) await waits[i];
  } finally { globalThis.fetch = realFetch; }
  const firstWork = sqls.findIndex((s) => !/usage_meter/.test(s));
  const settle = sqls.findIndex((s) => /INSERT INTO usage_meter/.test(s) && /rows_written \+ excluded\.rows_written/.test(s));
  assert.ok(firstWork >= 0, 'the cron ran at least one query');
  assert.ok(settle > firstWork, 'the meter upsert ran after the work, carrying its reads');
});
