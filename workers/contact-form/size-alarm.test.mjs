import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { checkDatabaseSize } from './size-alarm.js';

// node:sqlite D1 shim; size_after is whatever the test sets.
function fakeEnv(sizeBytes) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./schema-usage-meter-v1.sql', import.meta.url), 'utf8'));
  const state = { size: sizeBytes };
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { db.prepare(sql).run(...args); return { meta: { size_after: state.size } }; },
  });
  return { env: { DB: { prepare: (sql) => stmt(sql) } }, state, db };
}
const mailer = (ok = true) => { const sent = []; const send = async (subject, text, html) => { sent.push({ subject, text, html }); return ok; }; return { sent, send }; };

test('under 300 MB: no email, size reported', async () => {
  const { env } = fakeEnv(211218432); const m = mailer();
  const r = await checkDatabaseSize(env, m.send);
  assert.equal(m.sent.length, 0);
  assert.equal(Math.round(r.sizeMb), 211);
});

test('each level emails once, never twice', async () => {
  const { env, state } = fakeEnv(310e6); const m = mailer();
  await checkDatabaseSize(env, m.send); await checkDatabaseSize(env, m.send);
  assert.equal(m.sent.length, 1);
  assert.match(m.sent[0].subject, /310 MB of its 500 MB/);
  state.size = 405e6;
  await checkDatabaseSize(env, m.send); await checkDatabaseSize(env, m.send);
  assert.equal(m.sent.length, 2);
  state.size = 455e6;
  await checkDatabaseSize(env, m.send); await checkDatabaseSize(env, m.send);
  assert.equal(m.sent.length, 3);
  assert.match(m.sent[2].text, /passed 450 MB/);
});

test('a jump over two levels sends one email and marks the lower level', async () => {
  const { env, state, db } = fakeEnv(460e6); const m = mailer();
  await checkDatabaseSize(env, m.send);
  assert.equal(m.sent.length, 1);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM usage_meter WHERE day='size-alert'").get().c, 3);
  state.size = 410e6; await checkDatabaseSize(env, m.send);
  assert.equal(m.sent.length, 1);
});

test('failed email does not use up the level: tried again next run', async () => {
  const { env } = fakeEnv(320e6);
  const bad = mailer(false); await checkDatabaseSize(env, bad.send);
  const good = mailer(true); await checkDatabaseSize(env, good.send);
  assert.equal(good.sent.length, 1);
});

test('no size in the reply: nothing happens', async () => {
  const { env } = fakeEnv(undefined); const m = mailer();
  const r = await checkDatabaseSize(env, m.send);
  assert.equal(r.sizeMb, null); assert.equal(m.sent.length, 0);
});

import { checkAllDatabaseSizes } from './size-alarm.js';
test('every database on the account is watched; one email lists all that newly passed a level; each level once', async () => {
  const { env, db } = fakeEnv(211e6);
  const mk = (size) => ({ prepare: () => ({ run: async () => ({ meta: { size_after: size } }) }) });
  env.DB_TRACKER = mk(4e6); env.DB_CENTRAL = mk(305e6); env.DB_DIP = mk(1e6); env.DB_PAPERCLIP = mk(0.5e6);
  const m = mailer();
  const r = await checkAllDatabaseSizes(env, m.send);
  assert.equal(r.sizes.length, 5);
  assert.equal(m.sent.length, 1);
  assert.match(m.sent[0].subject, /dolphin-central-knowledge is 305 MB/);
  await checkAllDatabaseSizes(env, m.send);
  assert.equal(m.sent.length, 1, 'same level not announced twice');
  env.DB_TRACKER = mk(410e6); env.DB_CENTRAL = mk(455e6);
  await checkAllDatabaseSizes(env, m.send);
  assert.equal(m.sent.length, 2);
  assert.match(m.sent[1].subject, /2 databases passed/);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM usage_meter WHERE day='size-alert' AND kind LIKE 'dolphin-central-knowledge:%'").get().c, 3);
});
test('a database that cannot be reached is reported as unknown and does not stop the others', async () => {
  const { env } = fakeEnv(211e6);
  env.DB_TRACKER = { prepare: () => ({ run: async () => { throw new Error('down'); } }) };
  env.DB_CENTRAL = { prepare: () => ({ run: async () => ({ meta: { size_after: 460e6 } }) }) };
  const m = mailer();
  const r = await checkAllDatabaseSizes(env, m.send);
  assert.equal(r.sizes.find((s) => s.name === 'dolphin-email-tracker').sizeMb, null);
  assert.equal(m.sent.length, 1);
  assert.equal(r.sizes.find((s) => s.name === 'dip-quotes').missing, true);
});
