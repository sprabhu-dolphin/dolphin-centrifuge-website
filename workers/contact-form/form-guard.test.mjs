import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { takeFormStoreSlot, takeNotSavedEmailSlot, takeDailySlot } from './form-guard.js';
import { guardedFetch } from './index.js';

function meterDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./schema-usage-meter-v1.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...args), meta: { rows_read: 3 } }),
    run: async () => { db.prepare(sql).run(...args); return { meta: {} }; },
  });
  return { db, binding: { prepare: (sql) => stmt(sql) } };
}

test('stored form posts: the 3rd post of a cap of 2 is refused; the next day starts again', async () => {
  const { binding } = meterDb(); const env = { DB: binding, FORM_STORE_DAILY: '2' };
  assert.equal(await takeFormStoreSlot(env, Date.UTC(2026, 11, 4, 12)), 'ok');
  assert.equal(await takeFormStoreSlot(env, Date.UTC(2026, 11, 4, 13)), 'ok');
  assert.equal(await takeFormStoreSlot(env, Date.UTC(2026, 11, 4, 14)), 'over');
  assert.equal(await takeFormStoreSlot(env, Date.UTC(2026, 11, 5, 0, 1)), 'ok');
});

test('NOT SAVED emails: capped, then exactly one summary a day, never a second', async () => {
  const { binding } = meterDb(); const env = { DB: binding, FORM_NOTSAVED_EMAIL_DAILY: '2' };
  const t = Date.UTC(2026, 11, 4, 12);
  assert.deepEqual(await takeNotSavedEmailSlot(env, t), { send: true, summary: false });
  assert.deepEqual(await takeNotSavedEmailSlot(env, t), { send: true, summary: false });
  assert.deepEqual(await takeNotSavedEmailSlot(env, t), { send: false, summary: true });
  assert.deepEqual(await takeNotSavedEmailSlot(env, t), { send: false, summary: false });
  assert.deepEqual(await takeNotSavedEmailSlot(env, t + 86400000), { send: true, summary: false });
});

test('if D1 cannot count: the owner email is still sent (fail open), storing is not attempted as "ok"', async () => {
  const broken = { prepare: () => ({ bind: () => ({ all: async () => { throw new Error('D1 down'); } }) }) };
  const env = { DB: broken };
  assert.deepEqual(await takeNotSavedEmailSlot(env), { send: true, summary: false });
  assert.equal(await takeDailySlot(env, 'form', 5), 'unknown');
});

test('read share: once used up the dashboard still answers (owner order 2026-12-16), beacons answer 200 recorded:false, nothing throws', async () => {
  const token = 'test-token';
  const hash = Buffer.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))).toString('hex');
  const { db, binding } = meterDb();
  // every query that is not about the meter "reads" 600 rows
  const raw = {
    prepare: (sql) => {
      const meter = /usage_meter/.test(sql);
      const mk = (args) => ({
        bind: (...a) => mk(a),
        all: async () => meter ? { results: db.prepare(sql).all(...args), meta: { rows_read: 1 } } : { results: [], meta: { rows_read: 600 } },
        run: async () => meter ? (db.prepare(sql).run(...args), { meta: {} }) : { meta: { rows_read: 600 } },
      });
      return mk([]);
    },
  };
  const env = { DB: raw, DC_ADMIN_TOKEN_HASH: hash, FORMS_DAILY_ROWS_READ: '500' };
  const pending = []; const ctx = { waitUntil: (p) => pending.push(p) };
  const admin = () => guardedFetch(new Request('https://x.test/admin/submissions', { headers: { Authorization: 'Bearer ' + token } }), env, ctx);
  db.prepare(`INSERT INTO usage_meter (day, kind, rows_written, requests) VALUES (?, 'reads', 1000, 1)`).run(new Date().toISOString().slice(0, 10));
  const first = await admin();
  assert.notEqual(first.status, 503, 'the dashboard runs with the share already used up');
  await Promise.all(pending);
  const second = await admin();
  assert.notEqual(second.status, 503, 'and keeps running');
  const beacon = await guardedFetch(new Request('https://x.test/track/event', {
    method: 'POST',
    headers: { Origin: 'https://dolphincentrifuge.com', 'User-Agent': 'Mozilla/5.0', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_type: 'phone_click', attribution: { visitor_id: 'abcdefgh12345678' } }),
  }), env, ctx);
  assert.ok(beacon.status === 200 || beacon.status === 204, 'beacons never fail the visitor (status ' + beacon.status + ')');
});

test('read share: the dashboard is never refused (owner order 2026-12-16); the beacons stop at the full 300,000', async () => {
  const token = 'test-token';
  const hash = Buffer.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))).toString('hex');
  const today = new Date().toISOString().slice(0, 10);
  const scenario = async (alreadyRead) => {
    const { db } = meterDb();
    db.prepare(`INSERT INTO usage_meter (day, kind, rows_written, requests) VALUES (?, 'reads', ?, 1)`).run(today, alreadyRead);
    // A fresh binding per scenario (the meter keeps one state per binding); non-meter queries read 1 row and find nothing.
    const raw = { prepare: (sql) => { const mk = (args) => ({
      bind: (...a) => mk(a),
      all: async () => /usage_meter/.test(sql) ? { results: db.prepare(sql).all(...args), meta: { rows_read: 1 } } : { results: [], meta: { rows_read: 1 } },
      run: async () => /usage_meter/.test(sql) ? (db.prepare(sql).run(...args), { meta: {} }) : { meta: { rows_read: 1 } },
    }); return mk([]); } };
    const env = { DB: raw, DC_ADMIN_TOKEN_HASH: hash };
    const ctx = { waitUntil() {} };
    const admin = await guardedFetch(new Request('https://x.test/admin/submissions', { headers: { Authorization: 'Bearer ' + token } }), env, ctx);
    const pageview = await guardedFetch(new Request('https://x.test/track/pageview', {
      method: 'POST',
      headers: { Origin: 'https://dolphincentrifuge.com', 'User-Agent': 'Mozilla/5.0', 'Content-Type': 'text/plain', 'CF-Connecting-IP': '203.0.113.9' },
      body: JSON.stringify({ attribution: { visitor_id: 'abcdefgh12345678', session_id: 'dss_1234abcd' } }),
    }), env, ctx);
    return { admin: admin.status, beacon: (await pageview.json()).reason || 'recorded' };
  };
  const original = console.error; console.error = () => {};
  try {
    assert.deepEqual(await scenario(240000), { admin: 200, beacon: 'recorded' });
    assert.deepEqual(await scenario(260000), { admin: 200, beacon: 'recorded' }, 'past the old 250,000 the dashboard still answers');
    const full = await scenario(300000);
    assert.equal(full.admin, 200, 'the dashboard answers even with the whole share used');
    assert.equal(full.beacon, 'read_share');
    assert.equal((await scenario(50000000)).admin, 200);
  } finally { console.error = original; }
});
