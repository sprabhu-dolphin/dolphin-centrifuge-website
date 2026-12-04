import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import worker from './workers/contact-form/index.js';

const dir = new URL('./workers/contact-form/', import.meta.url);
const sql = (name) => readFileSync(new URL(name, dir), 'utf8');
const TOKEN = 'test-admin-token';
const adminHash = createHash('sha256').update(TOKEN).digest('hex');

function database() {
  const db = new DatabaseSync(':memory:');
  db.exec(sql('schema.sql'));
  db.exec(sql('schema-read-bounds-v1.sql'));
  db.exec(sql('schema-usage-meter-v1.sql'));
  return db;
}
function d1(db) {
  return {
    prepare(text) {
      return {
        bind(...values) { this.values = values; return this; },
        all: async function () { return { results: db.prepare(text).all(...(this.values || [])), success: true }; },
        first: async function () { return db.prepare(text).get(...(this.values || [])) ?? null; },
        run: async function () { const r = db.prepare(text).run(...(this.values || [])); return { success: true, meta: { last_row_id: Number(r.lastInsertRowid) } }; },
      };
    },
  };
}
const admin = (env, path, init = {}) => worker.fetch(
  new Request('https://worker.example' + path, { ...init, headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' } }),
  { DC_ADMIN_TOKEN_HASH: adminHash, ...env }, { waitUntil() {} },
);
const addSubmission = (db, fields) => db.prepare(
  `INSERT INTO submissions (created_at, first_name, last_name, company, email, phone, contact_method, country, fluid_type, capacity, centrifuge_condition, deleted)
   VALUES (?, ?, ?, ?, ?, ?, 'email', 'US', 'oil', '10', 'x', 0)`,
).run(fields.at || new Date().toISOString(), fields.first || 'A', fields.last || 'B', fields.company || '', fields.email || '', fields.phone || '');

test('phone calls match a saved lead or visitor in any common number format, and unknown numbers stay unmatched', async () => {
  const db = database();
  addSubmission(db, { phone: '(248) 522-2573', email: 'a@x.com', company: 'Alpha' });
  addSubmission(db, { phone: '+1 313.555.0100', email: 'b@x.com', company: 'Beta' });
  addSubmission(db, { phone: '734-555-0199', email: 'c@x.com', company: 'Gamma' });
  db.prepare("INSERT INTO visitor_profiles (visitor_id, first_seen_at, last_seen_at, contact_phone) VALUES ('dvr_phone_only','2026-12-01T00:00:00Z','2026-12-01T00:00:00Z','(586) 555-0123')").run();
  const calls = ['248-522-2573', '3135550100', '+1 (734) 555-0199', '586.555.0123', '555-000-1234'].map((caller, i) => ({ source_message_id: 'm' + i, caller, created_at: '2026-12-03T12:00:00Z' }));
  const response = await admin({ DB: d1(db) }, '/admin/calls/ingest', { method: 'POST', body: JSON.stringify({ calls }) });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  const status = Object.fromEntries(body.data.map((r) => [r.caller_phone, r.match_status]));
  assert.match(status['248-522-2573'], /^matched_submission_phone/);
  assert.match(status['3135550100'], /^matched_submission_phone/);
  assert.match(status['+1 (734) 555-0199'], /^matched_submission_phone/);
  assert.equal(status['586.555.0123'], 'matched_visitor_phone');
  assert.equal(status['555-000-1234'], 'unmatched');
});

test('a call ingest is limited to 100 records a request', async () => {
  const db = database();
  const calls = Array.from({ length: 101 }, (_, i) => ({ source_message_id: 'x' + i, caller: '5550000000' }));
  const response = await admin({ DB: d1(db) }, '/admin/calls/ingest', { method: 'POST', body: JSON.stringify({ calls }) });
  assert.equal(response.status, 413);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM calls').get().n, 0);
});

test('dashboard event reads without dates cover only the last 30 days, and an old start date is moved up to 92 days', async () => {
  const db = database();
  const day = 86400000;
  const ev = db.prepare("INSERT INTO visitor_events (created_at, visitor_id, session_id, event_type, page_path) VALUES (?, ?, ?, 'pageview', '/p/')");
  ev.run(new Date(Date.now() - 5 * day).toISOString(), 'dvr_recent_aaaa', 's1');       // inside 30 days
  ev.run(new Date(Date.now() - 60 * day).toISOString(), 'dvr_mid_aaaaaaa', 's2');      // inside 92, outside 30
  ev.run(new Date(Date.now() - 200 * day).toISOString(), 'dvr_old_aaaaaaa', 's3');     // outside 92
  const pv = async (query) => (await (await admin({ DB: d1(db) }, '/admin/summary' + query)).json()).pageviews;
  assert.equal(await pv(''), 1, 'no dates: last 30 days');
  assert.equal(await pv('?start=2020-01-01'), 2, 'very old start: moved up to 92 days');
  const start = new Date(Date.now() - 70 * day).toISOString().slice(0, 10);
  assert.equal(await pv('?start=' + start), 2, 'a start inside the cap is honoured');
  const recent = new Date(Date.now() - 10 * day).toISOString().slice(0, 10);
  assert.equal(await pv('?start=' + recent), 1);
});

test('lead reconnect check still finds an earlier lead by email (any case), phone or company', async () => {
  const db = database();
  addSubmission(db, { email: 'Lead@Example.com', company: 'Acme Fluids', phone: '(248) 522-2573', at: '2026-11-01T00:00:00Z' });
  const found = async (email, company, phone) => {
    const rows = db.prepare(`SELECT id FROM submissions WHERE +deleted = 0 AND (LOWER(email) = LOWER(?) OR REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(phone,' ',''),'-',''),'(',''),')',''),'.',''),'+','') = ? OR LOWER(company) = LOWER(?))`).all(email, phone, company);
    return rows.length;
  };
  assert.equal(await found('lead@example.com', 'x', '0'), 1);
  assert.equal(await found('n@n.com', 'ACME FLUIDS', '0'), 1);
  assert.equal(await found('n@n.com', 'x', '2485222573'), 1);
  assert.equal(await found('n@n.com', 'x', '0'), 0);
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT id FROM submissions WHERE +deleted = 0 AND (LOWER(email) = LOWER(?) OR LOWER(company) = LOWER(?))").all('a', 'b').map((r) => r.detail).join(' ');
  assert.match(plan, /MULTI-INDEX OR/);
  assert.doesNotMatch(plan, /SCAN submissions/);
});

test('the weekly report token cannot force an uncached read; the admin token can', async () => {
  const source = readFileSync(new URL('./workers/contact-form/index.js', import.meta.url), 'utf8');
  assert.match(source, /truthyParam\(url\.searchParams\.get\('nocache'\)\) && await tokenMatchesHash\(bearerTokenFromRequest\(request\), env\.DC_ADMIN_TOKEN_HASH\)/);
});
