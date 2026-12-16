import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyTurnstile } from './turnstile.js';
import worker from './index.js';

const request = new Request('https://dolphin-contact-form.dolphin-centrifuge.workers.dev/');

test('missing tokens or configuration never reach Siteverify', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network access'); });
  for (const token of [undefined, '', ' ', {}, 'x'.repeat(2049)]) {
    assert.equal(await verifyTurnstile(token, 'test-secret', request, 'contact'), false);
  }
  assert.equal(await verifyTurnstile('test-token', '', request, 'contact'), false);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('only successful tokens for our hostname and matching form are accepted', async (t) => {
  let result;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.equal(options.body.get('response'), 'test-token');
    assert.ok(options.signal);
    return Response.json(result);
  });
  for (const action of ['contact', 'parts_rfq']) {
    for (const hostname of ['dolphincentrifuge.com', 'www.dolphincentrifuge.com']) {
      result = { success: true, hostname, action };
      assert.equal(await verifyTurnstile('test-token', 'test-secret', request, action), true);
    }
    for (const invalid of [
      { success: false, 'error-codes': ['timeout-or-duplicate'] },
      { success: true, hostname: 'elsewhere.example', action },
      { success: true, hostname: 'dolphincentrifuge.com', action: 'unrelated' },
      { success: true },
    ]) {
      result = invalid;
      assert.equal(await verifyTurnstile('test-token', 'test-secret', request, action), false);
    }
  }
});

test('verification outages and malformed responses reject the request', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Timeout'); });
  assert.equal(await verifyTurnstile('test-token', 'test-secret', request, 'contact'), false);
  fetchMock.mock.mockImplementation(async () => new Response('unavailable', { status: 503 }));
  assert.equal(await verifyTurnstile('test-token', 'test-secret', request, 'contact'), false);
  fetchMock.mock.mockImplementation(async () => new Response('not JSON'));
  assert.equal(await verifyTurnstile('test-token', 'test-secret', request, 'contact'), false);
});

// Owner ruling 2026-12-16: a failed, missing or unreachable security check never throws a request away. Both public handlers
// save and email it, marked SUSPECT, and never report it to ad platforms.
const contactLead = {
  first_name: 'Test', last_name: 'Lead', company: 'Example Co', email: 'lead@example.com', email_confirm: 'lead@example.com',
  phone: '5550001111', contact_method: 'email', country: 'US', us_state: 'MI', fluid_type: 'Oil', centrifuge_condition: 'remanufactured_ok',
};
const partsLead = { customer: { name: 'Test Lead', company: 'Example Co', email: 'lead@example.com', phone: '5550001111' }, parts: [{ part_number: '123', description: 'Seal kit', quantity: 1 }] };
function leadDb({ storeFull = false, failInsert = false } = {}) {
  const writes = [];
  const stmt = (sql, values = []) => ({
    bind: (...v) => stmt(sql, v),
    all: async () => ({ results: /INSERT INTO usage_meter/.test(sql) && !(storeFull && values[1] === 'form') ? [{ rows_written: 1 }] : [], meta: { rows_read: 0 } }),
    first: async () => null,
    run: async () => {
      writes.push({ sql, values });
      if (failInsert && /INSERT INTO submissions/.test(sql)) throw new Error('D1 refused');
      return { success: true, meta: { last_row_id: 42 } };
    },
  });
  return { writes, prepare: (sql) => stmt(sql) };
}
async function postLead(t, path, token, siteverify, { extra = {}, db = leadDb(), resendStatus = 200 } = {}) {
  const mails = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).includes('challenges.cloudflare.com')) return siteverify();
    if (String(url).includes('api.resend.com')) { mails.push(JSON.parse(options.body)); return new Response('{}', { status: resendStatus }); }
    return new Response('{}');
  });
  const body = path === '/parts' ? { ...partsLead, ...extra } : { ...contactLead, ...extra };
  if (token !== undefined) body['cf-turnstile-response'] = token;
  const original = console.error; console.error = () => {};
  try {
    const response = await worker.fetch(new Request(new URL(path, request.url), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), { TURNSTILE_SECRET_KEY: 'test-secret', RESEND_API_KEY: 're_test', DB: db }, { waitUntil() {} });
    return { response, json: await response.json(), db, mails };
  } finally { console.error = original; t.mock.restoreAll(); }
}

test('both public handlers save and email a request with a missing or invalid verification, marked SUSPECT', async (t) => {
  for (const path of ['/', '/parts']) {
    for (const token of [undefined, 'invalid-token']) {
      const { response, json, db, mails } = await postLead(t, path, token, async () => Response.json({ success: false }));
      assert.equal(response.status, 200, path + ' ' + token);
      assert.equal(json.success, true);
      assert.equal(json.openai_event_id ?? null, null, 'suspects are never sent to ad platforms');
      assert.equal(db.writes.filter((w) => /INSERT INTO submissions/.test(w.sql)).length, 1, 'saved');
      const mark = db.writes.find((w) => /UPDATE submissions SET admin_notes/.test(w.sql));
      assert.match(mark.values[0], /^SUSPECT: security check not passed or missing/);
      const mail = mails.find((m) => /SUSPECT/.test(m.subject));
      assert.ok(mail, 'emailed with SUSPECT in the subject');
      assert.match(mail.subject, /^SUSPECT \(security check not passed or missing\) \| /);
    }
  }
});

test('a passed verification is saved and emailed with no SUSPECT mark', async (t) => {
  for (const [path, action] of [['/', 'contact'], ['/parts', 'parts_rfq']]) {
    const { response, db, mails } = await postLead(t, path, 'good', async () => Response.json({ success: true, hostname: 'dolphincentrifuge.com', action }));
    assert.equal(response.status, 200);
    assert.equal(db.writes.some((w) => /admin_notes/.test(w.sql) && /SUSPECT/.test(String(w.values[0]))), false);
    assert.equal(mails.some((m) => /SUSPECT/.test(m.subject)), false);
    assert.ok(mails.length >= 1);
  }
});

test('checkTurnstile tells a Siteverify outage apart from a rejected token', async (t) => {
  const { checkTurnstile } = await import('./turnstile.js');
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Timeout'); });
  assert.equal(await checkTurnstile('test-token', 'test-secret', request, 'contact'), 'unavailable');
  fetchMock.mock.mockImplementation(async () => new Response('unavailable', { status: 503 }));
  assert.equal(await checkTurnstile('test-token', 'test-secret', request, 'contact'), 'unavailable');
  fetchMock.mock.mockImplementation(async () => new Response('not JSON'));
  assert.equal(await checkTurnstile('test-token', 'test-secret', request, 'contact'), 'unavailable');
  fetchMock.mock.mockImplementation(async () => Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] }));
  assert.equal(await checkTurnstile('test-token', 'test-secret', request, 'contact'), 'rejected');
  fetchMock.mock.mockImplementation(async () => new Response('bad request', { status: 400 }));
  assert.equal(await checkTurnstile('test-token', 'test-secret', request, 'contact'), 'rejected');
  assert.equal(await checkTurnstile('', 'test-secret', request, 'contact'), 'rejected');
});

test('a Siteverify outage never loses the request: saved and emailed, marked SUSPECT', async (t) => {
  for (const outage of [async () => { throw new Error('network'); }, async () => new Response('down', { status: 502 })]) {
    for (const path of ['/', '/parts']) {
      const { response, db, mails } = await postLead(t, path, 'token', outage);
      assert.equal(response.status, 200);
      assert.equal(db.writes.filter((w) => /INSERT INTO submissions/.test(w.sql)).length, 1);
      assert.ok(mails.some((m) => /^SUSPECT \(security check could not run\) \| /.test(m.subject)));
    }
  }
});

const passed = (action) => async () => Response.json({ success: true, hostname: 'dolphincentrifuge.com', action });

test('a filled hidden spam-trap field never throws a request away: saved and emailed, marked SUSPECT', async (t) => {
  for (const [path, action] of [['/', 'contact'], ['/parts', 'parts_rfq']]) {
    const { response, json, db, mails } = await postLead(t, path, 'good', passed(action), { extra: { 'bot-field': 'x' } });
    assert.equal(response.status, 200);
    assert.equal(json.suspect, true, 'the page is told so it does not count a conversion');
    assert.equal(db.writes.filter((w) => /INSERT INTO submissions/.test(w.sql)).length, 1);
    assert.ok(mails.some((m) => /^SUSPECT \(hidden spam-trap field was filled\) \| /.test(m.subject)));
  }
});

test('a normal lead is not marked suspect in the answer to the page', async (t) => {
  const { json } = await postLead(t, '/', 'good', passed('contact'));
  assert.equal(json.success, true);
  assert.equal('suspect' in json, false);
});

test('past the daily store count, or when D1 refuses, every request is still emailed (no NOT SAVED email cap)', async (t) => {
  for (const options of [{ storeFull: true }, { failInsert: true }]) {
    for (const [path, action] of [['/', 'contact'], ['/parts', 'parts_rfq']]) {
      for (let i = 0; i < 3; i++) {
        const db = leadDb(options);
        const { response, json, mails } = await postLead(t, path, 'good', passed(action), { db, extra: { 'bot-field': i === 2 ? 'x' : '' } });
        assert.equal(response.status, 200, JSON.stringify(options) + path);
        assert.equal(json.success, true);
        assert.ok(mails.some((m) => /NOT SAVED TO DASHBOARD/.test(m.subject)));
      }
    }
  }
});

test('a SUSPECT note survives an email failure: the row says EMAIL NOT SENT first, then keeps the SUSPECT note', async (t) => {
  const { response, db } = await postLead(t, '/', undefined, async () => Response.json({ success: false }), { resendStatus: 503 });
  assert.equal(response.status, 200);
  const notes = db.writes.filter((w) => /UPDATE submissions SET admin_notes/.test(w.sql));
  assert.match(notes[0].values[0], /^SUSPECT/);
  const last = notes[notes.length - 1];
  assert.match(last.values[0], /^EMAIL NOT SENT/);
  assert.match(last.sql, /\|\| CASE WHEN COALESCE\(admin_notes, ''\) = '' THEN '' ELSE ' \| ' \|\| admin_notes END/);
});
