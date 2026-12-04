import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from './workers/contact-form/index.js';
import {
  BEACON_MAX_BODY_BYTES, ROWS_KNOWN_VISITOR, ROWS_NEW_VISITOR, checkBeaconRequest, isAllowedBeaconOrigin,
  isWellFormedVisitorId, looksLikeBot, reserveDailyRows, utcDay,
} from './workers/contact-form/beacon-guard.js';

const METER_SQL = readFileSync(new URL('./workers/contact-form/schema-usage-meter-v1.sql', import.meta.url), 'utf8');
const browserHeaders = { 'Content-Type': 'text/plain', Origin: 'https://dolphincentrifuge.com', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36' };

// A D1-shaped wrapper over a real SQLite database, so the meter statement runs exactly as it will in D1.
function sqliteD1(db, log = []) {
  return {
    log,
    prepare(sql) {
      return {
        bind(...values) { this.values = values; return this; },
        all: async function () { log.push(sql); return { results: db.prepare(sql).all(...(this.values || [])), success: true }; },
        first: async function () { log.push(sql); return db.prepare(sql).get(...(this.values || [])) ?? null; },
        run: async function () { log.push(sql); const r = db.prepare(sql).run(...(this.values || [])); return { success: true, meta: { last_row_id: Number(r.lastInsertRowid) } }; },
      };
    },
  };
}
function meterDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(METER_SQL);
  return db;
}

test('daily meter stops exactly at the budget and a refused beacon writes nothing', async () => {
  const db = meterDb();
  const env = { DB: sqliteD1(db) };
  const results = [];
  for (let i = 0; i < 5; i++) results.push(await reserveDailyRows(env, 'beacon', ROWS_NEW_VISITOR, 30));
  assert.deepEqual(results, [true, true, false, false, false]); // 12 + 12 = 24; a third 12 would pass 30
  assert.equal(db.prepare('SELECT rows_written, requests FROM usage_meter').get().rows_written, 24);
  assert.equal(db.prepare('SELECT requests FROM usage_meter').get().requests, 2);
  assert.equal(await reserveDailyRows(env, 'beacon', ROWS_KNOWN_VISITOR, 30), false); // 24 + 7 = 31 > 30
  assert.equal(await reserveDailyRows(env, 'beacon', 6, 30), true); // 24 + 6 = 30 fits exactly
});

test('daily meter starts over each UTC day and keeps kinds apart', async () => {
  const db = meterDb();
  const env = { DB: sqliteD1(db) };
  const day1 = Date.parse('2026-12-04T23:59:00Z');
  const day2 = Date.parse('2026-12-05T00:01:00Z');
  assert.equal(await reserveDailyRows(env, 'beacon', 12, 12, day1), true);
  assert.equal(await reserveDailyRows(env, 'beacon', 12, 12, day1), false);
  assert.equal(await reserveDailyRows(env, 'beacon', 12, 12, day2), true);
  assert.equal(await reserveDailyRows(env, 'beacon-alert', 1, 1, day1), true);
  assert.equal(utcDay(day2), '2026-12-05');
});

test('meter fails closed when D1 cannot answer', async () => {
  const env = { DB: { prepare() { return { bind() { return this; }, all: async () => { throw new Error('D1 refused'); } }; } } };
  const original = console.error; console.error = () => {};
  try { assert.equal(await reserveDailyRows(env, 'beacon', 12, 100), false); } finally { console.error = original; }
  assert.equal(await reserveDailyRows({}, 'beacon', 12, 100), false);
});

test('origin, bot, size and visitor id checks', async () => {
  const req = (headers, extra = {}) => Object.assign(new Request('https://worker.example/track/pageview', { method: 'POST', headers, body: '{}' }), extra);
  assert.equal(isAllowedBeaconOrigin(req({ Origin: 'https://dolphincentrifuge.com' })), true);
  assert.equal(isAllowedBeaconOrigin(req({ Origin: 'https://www.dolphincentrifuge.com' })), true);
  assert.equal(isAllowedBeaconOrigin(req({ Origin: 'https://evil.example' })), false);
  assert.equal(isAllowedBeaconOrigin(req({})), false);
  assert.equal(isAllowedBeaconOrigin(req({ Referer: 'https://dolphincentrifuge.com/used-oil/' })), true);
  assert.equal(isAllowedBeaconOrigin(req({ Referer: 'https://dolphincentrifuge.com.evil.example/' })), false);
  assert.equal(looksLikeBot(req(browserHeaders)), false);
  assert.equal(looksLikeBot(req({ 'User-Agent': 'curl/8.4.0' })), true);
  assert.equal(looksLikeBot(req({ 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' })), true);
  assert.equal(looksLikeBot(req({})), true);
  assert.equal(isWellFormedVisitorId('dvr_0b6f2c1e-8a41-4c0e-9a6e-1f2d3c4b5a69'), true);
  assert.equal(isWellFormedVisitorId('x'), false);
  assert.equal(isWellFormedVisitorId('a'.repeat(141)), false);
  assert.equal(isWellFormedVisitorId('<script>alert(1)</script>'), false);
  const big = new Request('https://worker.example/track/pageview', { method: 'POST', headers: { ...browserHeaders, 'Content-Length': String(BEACON_MAX_BODY_BYTES + 1) }, body: 'x' });
  assert.deepEqual(await checkBeaconRequest(big, {}), { ok: false, status: 413, reason: 'too_large' });
  const limited = { BEACON_LIMIT: { limit: async () => ({ success: false }) } };
  assert.equal((await checkBeaconRequest(req(browserHeaders), limited)).status, 429);
  assert.equal((await checkBeaconRequest(req(browserHeaders), {})).ok, true);
});

function recordingDb({ meterAllows = true, mcpCount = 0, failInsert = false } = {}) {
  const writes = [];
  return {
    writes,
    prepare(sql) {
      return {
        bind(...values) { this.values = values; return this; },
        all: async function () {
          if (sql.includes('usage_meter')) return { results: meterAllows ? [{ rows_written: 12 }] : [] };
          return { results: [] };
        },
        first: async function () {
          if (sql.includes("attribution_source = 'mcp'")) return { n: mcpCount };
          return null;
        },
        run: async function () {
          writes.push({ sql, values: this.values });
          if (failInsert && sql.includes('INSERT INTO submissions')) throw new Error('db_failed');
          return { success: true, meta: { last_row_id: 77 } };
        },
      };
    },
  };
}
const pageviewBody = JSON.stringify({ event_type: 'pageview', page: { path: '/used-oil/' }, attribution: { visitor_id: 'dvr_0b6f2c1e-8a41-4c0e', session_id: 'dss_1234abcd' } });
const beacon = (db, headers = browserHeaders, body = pageviewBody, env = {}) => worker.fetch(
  new Request('https://worker.example/track/pageview', { method: 'POST', headers, body }), { DB: db, ...env }, {},
);

test('Worker refuses forged, bot and oversized beacons without touching D1', async () => {
  for (const [headers, body, status] of [
    [{ 'Content-Type': 'text/plain', 'User-Agent': 'Mozilla/5.0 Chrome/130' }, pageviewBody, 403], // no Origin
    [{ ...browserHeaders, Origin: 'https://evil.example' }, pageviewBody, 403],
    [{ ...browserHeaders, 'User-Agent': 'python-requests/2.31' }, pageviewBody, 403],
    [browserHeaders, 'x'.repeat(BEACON_MAX_BODY_BYTES + 5), 413],
  ]) {
    const db = recordingDb();
    const response = await beacon(db, headers, body);
    assert.equal(response.status, status);
    assert.equal(db.writes.length, 0);
  }
});

test('Worker drops a beacon with a malformed visitor id before any D1 work', async () => {
  const db = recordingDb();
  const body = JSON.stringify({ attribution: { visitor_id: '<x>', session_id: 'dss_1234abcd' } });
  const response = await beacon(db, browserHeaders, body);
  assert.equal((await response.json()).recorded, false);
  assert.equal(db.writes.length, 0);
});

test('Worker records a beacon while the budget lasts and stops recording once it is spent', async () => {
  const open = recordingDb({ meterAllows: true });
  assert.equal((await beacon(open)).status, 200);
  assert.equal(open.writes.filter((w) => w.sql.includes('INSERT INTO visitor_events')).length, 1);
  const spent = recordingDb({ meterAllows: false });
  const response = await beacon(spent);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, recorded: false, reason: 'daily_budget' });
  assert.equal(spent.writes.length, 0);
});

const leadFields = {
  first_name: 'Test', last_name: 'Lead', company: 'Example Co', email: 'lead@example.com', email_confirm: 'lead@example.com',
  phone: '5550001111', contact_method: 'email', country: 'US', us_state: 'MI', fluid_type: 'Oil', centrifuge_condition: 'remanufactured_ok',
  dolphin_attribution: JSON.stringify({ form_name: 'mcp_request_quote', source: 'mcp', medium: 'agent', visitor_id: '', session_id: '' }),
};
async function submitLead(db, { emailOk = true, mcp = false, env = {} } = {}) {
  const originalFetch = globalThis.fetch; const originalError = console.error; const sent = [];
  console.error = () => {};
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('challenges.cloudflare.com')) return Response.json({ success: true, hostname: 'dolphincentrifuge.com', action: 'contact' });
    sent.push({ url: String(url), body: options && options.body ? JSON.parse(options.body) : null });
    return new Response('{}', { status: String(url).includes('api.resend.com') && !emailOk ? 503 : 200 });
  };
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (mcp) headers['X-Dolphin-MCP-Key'] = 'mcp-secret';
    const response = await worker.fetch(
      new Request('https://worker.example/', { method: 'POST', headers, body: JSON.stringify({ ...leadFields, 'cf-turnstile-response': 'tok' }) }),
      { DB: db, RESEND_API_KEY: 're_test', TURNSTILE_SECRET_KEY: 'ts', MCP_SUBMIT_KEY: 'mcp-secret', ...env }, { waitUntil() {} },
    );
    return { response, body: await response.json(), sent };
  } finally { globalThis.fetch = originalFetch; console.error = originalError; }
}

test('a real lead is stored and emailed even when the beacon budget is spent', async () => {
  const db = recordingDb({ meterAllows: false });
  const { response, body, sent } = await submitLead(db);
  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(db.writes.filter((w) => w.sql.includes('INSERT INTO submissions')).length, 1);
  assert.ok(sent.some((s) => s.url.includes('api.resend.com')));
  assert.equal(db.writes.some((w) => w.sql.includes('usage_meter')), false);
});

test('saved lead whose email failed: visitor sees success and the saved row is marked for the owner', async () => {
  const db = recordingDb();
  const { response, body } = await submitLead(db, { emailOk: false });
  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  const mark = db.writes.find((w) => w.sql.includes('UPDATE submissions SET admin_notes'));
  assert.ok(mark, 'row is marked');
  assert.match(mark.values[0], /^EMAIL NOT SENT to sales \(HTTP 503\)/);
  assert.equal(mark.values[1], 77);
});

test('lead that could not be saved but was emailed: visitor sees success and sales is told it is not in the dashboard', async () => {
  const db = recordingDb({ failInsert: true });
  const { response, body, sent } = await submitLead(db);
  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  const mail = sent.find((s) => s.url.includes('api.resend.com') && /Centrifuge Information Request/.test(s.body.subject));
  assert.match(mail.body.subject, /NOT SAVED TO DASHBOARD/);
});

test('lead that was neither saved nor emailed is never shown as success', async () => {
  const db = recordingDb({ failInsert: true });
  const { response, body } = await submitLead(db, { emailOk: false });
  assert.equal(response.status, 500);
  assert.equal(body.success, false);
});

test('MCP quotes stop at the daily cap before anything is stored or emailed', async () => {
  const full = recordingDb({ mcpCount: 25 });
  const { response, body, sent } = await submitLead(full, { mcp: true });
  assert.equal(response.status, 429);
  assert.equal(body.success, false);
  assert.equal(full.writes.length, 0);
  assert.equal(sent.some((s) => s.url.includes('api.resend.com')), false);
  const room = recordingDb({ mcpCount: 24 });
  assert.equal((await submitLead(room, { mcp: true })).response.status, 200);
  const custom = recordingDb({ mcpCount: 3 });
  assert.equal((await submitLead(custom, { mcp: true, env: { MCP_QUOTES_PER_DAY: '3' } })).response.status, 429);
});

test('MCP quote cap fails closed when D1 cannot count, but a normal form lead is not affected by it', async () => {
  const broken = recordingDb();
  const realPrepare = broken.prepare.bind(broken);
  broken.prepare = (sql) => { const s = realPrepare(sql); if (sql.includes("attribution_source = 'mcp'")) s.first = async () => { throw new Error('D1 refused'); }; return s; };
  const original = console.error; console.error = () => {};
  try {
    assert.equal((await submitLead(broken, { mcp: true })).response.status, 503);
    assert.equal((await submitLead(broken, { mcp: false })).response.status, 200);
  } finally { console.error = original; }
});
