import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './workers/contact-form/index.js';
import * as beaconGuard from './workers/contact-form/beacon-guard.js';
import {
  BEACON_MAX_BODY_BYTES, checkBeaconRequest, isAllowedBeaconOrigin, isWellFormedVisitorId, looksLikeBot, readBeaconBody,
} from './workers/contact-form/beacon-guard.js';

const browserHeaders = { 'Content-Type': 'text/plain', Origin: 'https://dolphincentrifuge.com', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36' };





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
  // Owner ruling 2026-12-16: no per-address rate limit on beacons, even if the old binding is still attached.
  const limited = { BEACON_LIMIT: { limit: async () => ({ success: false }) } };
  assert.equal((await checkBeaconRequest(req(browserHeaders), limited)).ok, true);
  assert.equal((await checkBeaconRequest(req(browserHeaders), {})).ok, true);
});

// The Worker runs every query through the read meter, which turns first() into all() (read-meter.js), so the fake answers
// the same rows through both. usage_meter upserts behave like the real ones: every kind ('form', 'mcpq:<hash>', 'beacon:<hash>',
// ...) keeps its own count and refuses past the cap the statement binds. `meterAllows: false` refuses the shared 'beacon' bucket.
function recordingDb({ meterAllows = true, mcpCount = 0, failInsert = false } = {}) {
  const writes = [];
  const meter = new Map();
  const rowsFor = (sql, values = []) => {
    if (sql.includes("attribution_source = 'mcp'")) return [{ n: mcpCount }];
    if (/^s*SELECT rows_written FROM usage_meter/i.test(sql)) return meter.has(values[1]) ? [{ rows_written: meter.get(values[1]) }] : [];
    if (!sql.includes('INSERT INTO usage_meter')) return [];
    if (sql.includes('DO NOTHING')) {
      const key = `${sql.includes("'beacon-budget-alert'") ? 'beacon-budget-alert' : values[1]}`;
      if (meter.has(key)) return [];
      meter.set(key, 1);
      return [{ kind: key }];
    }
    // reserveDailyRows binds (day, kind, rows, budget); takeDailySlot binds (day, kind, cap) and adds 1.
    const [, kind, a, b] = values;
    const add = values.length === 4 ? a : 1;
    const cap = values.length === 4 ? b : a;
    if (kind === 'beacon' && !meterAllows) return [];
    const total = (meter.get(kind) || 0) + add;
    if (meter.has(kind) && total > cap) return [];
    meter.set(kind, total);
    return [{ rows_written: total }];
  };
  return {
    writes,
    meter,
    prepare(sql) {
      return {
        bind(...values) { this.values = values; return this; },
        all: async function () { return { results: rowsFor(sql, this.values) }; },
        first: async function () { return rowsFor(sql, this.values)[0] ?? null; },
        run: async function () {
          writes.push({ sql, values: this.values });
          if (/^s*UPDATE usage_meter SET rows_written = rows_written - ?/i.test(sql)) meter.set('beacon', (meter.get('beacon') || 0) - this.values[0]);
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

test('owner ruling 2026-12-16: a beacon is recorded even when the old daily budget would have been spent', async () => {
  for (const meterAllows of [true, false]) {
    const db = recordingDb({ meterAllows });
    const response = await beacon(db);
    assert.equal(response.status, 200);
    assert.equal(db.writes.filter((w) => w.sql.includes('INSERT INTO visitor_events')).length, 1);
    assert.equal(db.writes.some((w) => w.sql.includes('usage_meter')), false, 'no budget bookkeeping');
  }
});

const leadFields = {
  first_name: 'Test', last_name: 'Lead', company: 'Example Co', email: 'lead@example.com', email_confirm: 'lead@example.com',
  phone: '5550001111', contact_method: 'email', country: 'US', us_state: 'MI', fluid_type: 'Oil', centrifuge_condition: 'remanufactured_ok',
  dolphin_attribution: JSON.stringify({ form_name: 'mcp_request_quote', source: 'mcp', medium: 'agent', visitor_id: '', session_id: '' }),
};
async function submitLead(db, { emailOk = true, mcp = false, env = {}, extraHeaders = {} } = {}) {
  const originalFetch = globalThis.fetch; const originalError = console.error; const sent = [];
  console.error = () => {};
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('challenges.cloudflare.com')) return Response.json({ success: true, hostname: 'dolphincentrifuge.com', action: 'contact' });
    sent.push({ url: String(url), body: options && options.body ? JSON.parse(options.body) : null });
    return new Response('{}', { status: String(url).includes('api.resend.com') && !emailOk ? 503 : 200 });
  };
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (mcp) { headers['X-Dolphin-MCP-Key'] = 'mcp-secret'; headers['X-Dolphin-MCP-Client'] = '0123456789abcdef'; }
    Object.assign(headers, extraHeaders);
    const response = await worker.fetch(
      new Request('https://worker.example/', { method: 'POST', headers, body: JSON.stringify({ ...leadFields, 'cf-turnstile-response': 'tok' }) }),
      { DB: db, RESEND_API_KEY: 're_test', TURNSTILE_SECRET_KEY: 'ts', MCP_SUBMIT_KEY: 'mcp-secret', ...env }, { waitUntil() {} },
    );
    return { response, body: await response.json(), sent };
  } finally { globalThis.fetch = originalFetch; console.error = originalError; }
}

test('a real lead is stored and emailed and touches no beacon bookkeeping', async () => {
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

// Owner ruling 2026-12-16: an AI-agent quote is never refused. Past the usual counts it is saved and emailed, marked SUSPECT.
test('MCP quotes past the daily count are still saved and emailed, marked SUSPECT and not sent to ad platforms', async () => {
  const full = recordingDb({ mcpCount: 25 });
  const { response, body, sent } = await submitLead(full, { mcp: true });
  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(full.writes.filter((w) => w.sql.includes('INSERT INTO submissions')).length, 1);
  const mark = full.writes.find((w) => w.sql.includes('UPDATE submissions SET admin_notes'));
  assert.match(mark.values[0], /^SUSPECT: more than 25 AI-agent quotes today/);
  const mail = sent.find((s) => s.url.includes('api.resend.com'));
  assert.match(mail.body.subject, /^SUSPECT \(more than 25 AI-agent quotes today\) \| Centrifuge Information Request/);
  assert.equal(body.openai_event_id ?? null, null);
  const room = recordingDb({ mcpCount: 24 });
  const ok = await submitLead(room, { mcp: true });
  assert.equal(ok.response.status, 200);
  assert.doesNotMatch(ok.sent.find((s) => s.url.includes('api.resend.com')).body.subject, /SUSPECT/);
});

test('an AI-agent quote sent faster than 5 a minute (flagged by dolphin-mcp) is saved and emailed, marked SUSPECT', async () => {
  const db = recordingDb();
  const { response, sent } = await submitLead(db, { mcp: true, extraHeaders: { 'X-Dolphin-MCP-Suspect': 'rate' } });
  assert.equal(response.status, 200);
  assert.equal(db.writes.filter((w) => w.sql.includes('INSERT INTO submissions')).length, 1);
  assert.match(sent.find((s) => s.url.includes('api.resend.com')).body.subject, /^SUSPECT \(AI agent sent more than 5 quotes in a minute\)/);
  // The header means nothing without the MCP key: a public post cannot mark itself or anyone else.
  const plain = await submitLead(recordingDb(), { extraHeaders: { 'X-Dolphin-MCP-Suspect': 'rate' } });
  assert.doesNotMatch(plain.sent.find((s) => s.url.includes('api.resend.com')).body.subject, /SUSPECT/);
});

test('MCP quote count unavailable (D1 cannot count): the quote is still saved and emailed, and a normal lead is unaffected', async () => {
  const broken = recordingDb();
  const realPrepare = broken.prepare.bind(broken);
  broken.prepare = (sql) => { const s = realPrepare(sql); if (sql.includes("attribution_source = 'mcp'")) { s.first = async () => { throw new Error('D1 refused'); }; s.all = s.first; } return s; };
  const original = console.error; console.error = () => {};
  try {
    const viaMcp = await submitLead(broken, { mcp: true });
    assert.equal(viaMcp.response.status, 200);
    assert.ok(viaMcp.sent.some((s) => s.url.includes('api.resend.com')));
    assert.equal((await submitLead(broken, { mcp: false })).response.status, 200);
  } finally { console.error = original; }
});


const fromAddress = (ip) => new Request('https://worker.example/track/pageview', { method: 'POST', headers: ip ? { 'CF-Connecting-IP': ip } : {} });






async function beaconsWithMail(db, count, env = {}) {
  const originalFetch = globalThis.fetch; const originalError = console.error; const mails = []; const answers = [];
  console.error = () => {};
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('api.resend.com')) mails.push(JSON.parse(options.body));
    return new Response('{}', { status: 200 });
  };
  try {
    for (let i = 0; i < count; i++) {
      const response = await beacon(db, { ...browserHeaders, 'CF-Connecting-IP': `198.51.100.${i + 1}` }, pageviewBody, { RESEND_API_KEY: 're_test', ...env });
      answers.push(await response.json());
    }
  } finally { globalThis.fetch = originalFetch; console.error = originalError; }
  return { mails, answers };
}

test('owner ruling 2026-12-16: many addresses and repeat beacons are all recorded, no budget email is ever sent', async () => {
  const db = recordingDb({ meterAllows: false });
  const { mails, answers } = await beaconsWithMail(db, 3);
  assert.equal(answers.every((a) => a.success === true && a.recorded !== false), true);
  assert.equal(mails.length, 0);
  const same = recordingDb();
  const headers = { ...browserHeaders, 'CF-Connecting-IP': '203.0.113.9' };
  for (let i = 0; i < 3; i++) {
    const answer = await (await beacon(same, headers, pageviewBody, { BEACON_ADDRESS_ROWS_WRITTEN: '12' })).json();
    assert.notEqual(answer.recorded, false);
  }
});

test('owner ruling 2026-12-16: the beacon budget, per-address share and budget alert no longer exist', () => {
  for (const name of ['reserveBeaconRows', 'reserveDailyRows', 'beaconBudgetEmail', 'BEACON_DAILY_ROWS_DEFAULT', 'BEACON_ADDRESS_ROWS_DEFAULT', 'BEACON_ALERT_DAILY_DEFAULT']) {
    assert.equal(name in beaconGuard, false, name);
  }
});

test('beacon body without Content-Length is read as a stream and refused past 32 KB', async () => {
  let pulled = 0;
  const chunk = new Uint8Array(8192).fill(32);
  const stream = new ReadableStream({ pull(controller) { pulled++; controller.enqueue(chunk); } }); // never ends on its own
  const request = new Request('https://worker.example/track/pageview', { method: 'POST', body: stream, duplex: 'half' });
  await assert.rejects(readBeaconBody(request), /too_large/);
  assert.ok(pulled <= 6, `stopped after ${pulled} chunks`);
  const small = new Request('https://worker.example/track/pageview', { method: 'POST', body: '{"a":1}' });
  assert.deepEqual(await readBeaconBody(small), { a: 1 });
  assert.deepEqual(await readBeaconBody(new Request('https://worker.example/', { method: 'POST' })), {});
});

test('stored lead whose email send throws: marked not emailed and the visitor still sees success', async () => {
  const db = recordingDb();
  const originalFetch = globalThis.fetch; const originalError = console.error;
  console.error = () => {};
  globalThis.fetch = async (url) => {
    if (String(url).includes('challenges.cloudflare.com')) return Response.json({ success: true, hostname: 'dolphincentrifuge.com', action: 'contact' });
    if (String(url).includes('api.resend.com')) throw new TypeError('fetch failed');
    return new Response('{}');
  };
  try {
    const response = await worker.fetch(
      new Request('https://worker.example/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...leadFields, 'cf-turnstile-response': 'tok' }) }),
      { DB: db, RESEND_API_KEY: 're_test', TURNSTILE_SECRET_KEY: 'ts' }, { waitUntil() {} },
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).success, true);
  } finally { globalThis.fetch = originalFetch; console.error = originalError; }
  const mark = db.writes.find((w) => w.sql.includes('UPDATE submissions SET admin_notes'));
  assert.ok(mark, 'row is marked');
  assert.match(mark.values[0], /^EMAIL NOT SENT to sales \(HTTP 0\)/);
});
