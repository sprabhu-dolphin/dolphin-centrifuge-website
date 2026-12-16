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

// Owner ruling 2026-12-16: a caller over its 3 is never refused; the quote goes on to the normal checks (here: missing fields).
test('form post: caller over its 3 is not refused for the count; the request goes on to the normal field checks', async () => {
  const { db, binding } = meterDb();
  const day = new Date().toISOString().slice(0, 10);
  db.prepare('INSERT INTO usage_meter (day, kind, rows_written, requests) VALUES (?, ?, 3, 3)').run(day, `mcpq:${A}`);
  const key = 'test-mcp-key';
  const res = await worker.fetch(new Request('https://forms.example/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Dolphin-MCP-Key': key, 'X-Dolphin-MCP-Client': A },
    body: JSON.stringify({ first_name: 'Test' }),
  }), { DB: binding, MCP_SUBMIT_KEY: key }, { waitUntil() {} });
  assert.notEqual(res.status, 429);
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /required fields/);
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

test('form post: an AI agent over its 3 a day is saved and emailed, marked SUSPECT with that reason', async () => {
  const { db, binding } = meterDb();
  const day = new Date().toISOString().slice(0, 10);
  db.prepare('INSERT INTO usage_meter (day, kind, rows_written, requests) VALUES (?, ?, 3, 3)').run(day, `mcpq:${A}`);
  const writes = []; const mails = [];
  const spy = { prepare: (sql) => {
    const inner = binding.prepare(sql);
    const wrap = (st) => ({
      bind: (...a) => wrap(st.bind(...a)),
      all: async () => (/usage_meter/.test(sql) ? st.all() : { results: [], meta: { rows_read: 0 } }),
      first: async () => (/usage_meter/.test(sql) ? st.first() : (/attribution_source = 'mcp'/.test(sql) ? { n: 0 } : null)),
      run: async () => { writes.push({ sql, a: st }); return /usage_meter/.test(sql) ? st.run() : { success: true, meta: { last_row_id: 9 } }; },
    });
    return wrap(inner);
  } };
  const originalFetch = globalThis.fetch; const originalError = console.error; console.error = () => {};
  globalThis.fetch = async (url, options) => { if (String(url).includes('api.resend.com')) mails.push(JSON.parse(options.body)); return new Response('{}'); };
  try {
    const key = 'test-mcp-key';
    const res = await worker.fetch(new Request('https://forms.example/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dolphin-MCP-Key': key, 'X-Dolphin-MCP-Client': A },
      body: JSON.stringify({ first_name: 'Test', last_name: 'Lead', company: 'Co', email: 'a@example.com', email_confirm: 'a@example.com', phone: '5550001111', contact_method: 'email', country: 'US', fluid_type: 'Oil', centrifuge_condition: 'any' }),
    }), { DB: spy, MCP_SUBMIT_KEY: key, RESEND_API_KEY: 're_test' }, { waitUntil() {} });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).suspect, true);
    assert.ok(writes.some((w) => /INSERT INTO submissions/.test(w.sql)));
    assert.ok(mails.some((m) => /^SUSPECT \(AI agent sent more than 3 quotes today\) \| /.test(m.subject)));
  } finally { globalThis.fetch = originalFetch; console.error = originalError; }
});
