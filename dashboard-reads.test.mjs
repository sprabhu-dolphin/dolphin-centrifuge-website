import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import worker, {
  adminCacheKey, adminRangeCacheSeconds, readSeoTrendWindow, readTrackedKeywords, DEFAULT_TRACKED_KEYWORDS,
} from './workers/contact-form/index.js';
import { SITE_CHANGES, WEEKLY_VISIBILITY } from './src/data/site-changes.mjs';

const dir = new URL('./workers/contact-form/', import.meta.url);
const sql = (name) => readFileSync(new URL(name, dir), 'utf8');
const TOKEN = 'test-admin-token';
const adminHash = createHash('sha256').update(TOKEN).digest('hex');

function database() {
  const db = new DatabaseSync(':memory:');
  db.exec(sql('schema.sql'));
  return db;
}
function d1(db, counter) {
  return {
    prepare(text) {
      return {
        bind(...values) { this.values = values; return this; },
        all: async function () { counter.queries++; return { results: db.prepare(text).all(...(this.values || [])), success: true }; },
        first: async function () { counter.queries++; return db.prepare(text).get(...(this.values || [])) ?? null; },
        run: async function () { const r = db.prepare(text).run(...(this.values || [])); return { success: true, meta: { last_row_id: Number(r.lastInsertRowid) } }; },
      };
    },
  };
}
// Minimal Cache API stand-in (caches.default), keyed by URL.
function installCache() {
  const store = new Map();
  globalThis.caches = {
    default: {
      async match(req) { const hit = store.get(new Request(req).url); return hit ? new Response(hit.body, hit.init) : undefined; },
      async put(req, res) { store.set(new Request(req).url, { body: await res.arrayBuffer(), init: { status: res.status, headers: [...res.headers] } }); },
    },
  };
  return store;
}
const call = (env, path, token = TOKEN) => worker.fetch(
  new Request('https://worker.example' + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} }),
  { DC_ADMIN_TOKEN_HASH: adminHash, ...env }, { waitUntil() {} },
);

test('summary and Pages answers are served from the edge cache on repeat loads, so D1 is read once', async (t) => {
  const store = installCache();
  t.after(() => { delete globalThis.caches; });
  const db = database();
  db.prepare("INSERT INTO visitor_events (created_at, visitor_id, session_id, event_type, page_path) VALUES (?, 'v1', 's1', 'pageview', '/a/')").run(new Date().toISOString());
  const counter = { queries: 0 };
  const env = { DB: d1(db, counter) };

  const first = await call(env, '/admin/pages?start=2026-01-01');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('X-Admin-Cache'), 'miss');
  assert.equal(first.headers.get('Cache-Control'), 'private, no-store');
  const afterFirst = counter.queries;
  assert.ok(afterFirst > 0);

  const second = await call(env, '/admin/pages?start=2026-01-01');
  assert.equal(second.headers.get('X-Admin-Cache'), 'hit');
  assert.deepEqual(await second.json(), await first.json());
  assert.equal(counter.queries, afterFirst, 'a cache hit reads nothing from D1');

  const fresh = await call(env, '/admin/pages?start=2026-01-01&fresh=1');
  assert.equal(fresh.headers.get('X-Admin-Cache'), 'miss');
  assert.ok(counter.queries > afterFirst);

  const summary = await call(env, '/admin/summary');
  assert.equal(summary.status, 200);
  assert.equal((await summary.json()).pageviews, 1);
  assert.ok(store.size >= 2);
});

test('the cache never answers without a valid token, and its key is not a public address', async (t) => {
  installCache();
  t.after(() => { delete globalThis.caches; });
  const counter = { queries: 0 };
  const env = { DB: d1(database(), counter) };
  await call(env, '/admin/summary');
  const anon = await call(env, '/admin/summary', '');
  assert.equal(anon.status, 401);
  const wrong = await call(env, '/admin/summary', 'nope');
  assert.equal(wrong.status, 401);
  const key = adminCacheKey(new Request('https://dolphincentrifuge.com/admin/pages?start=2026-12-01&fresh=1&end=2026-12-10'));
  assert.equal(key.url, 'https://dolphin-admin-cache.invalid/admin/pages?end=2026-12-10&start=2026-12-01');
});

test('a finished date range is cached for 6 hours, a range that includes today for 10 minutes', () => {
  const today = '2026-12-16';
  assert.equal(adminRangeCacheSeconds(new Request('https://x/admin/pages?end=2026-12-10'), today), 6 * 3600);
  assert.equal(adminRangeCacheSeconds(new Request('https://x/admin/pages?end=2026-12-16'), today), 600);
  assert.equal(adminRangeCacheSeconds(new Request('https://x/admin/pages'), today), 600);
});

test('seo-trend window and keywords are validated before they reach BigQuery', () => {
  assert.deepEqual(readSeoTrendWindow(new Request('https://x/admin/api/seo-trend'), '2026-12-16'), { days: 120, start: '2026-08-19', end: '2026-12-16' });
  assert.equal(readSeoTrendWindow(new Request('https://x/?days=9999'), '2026-12-16').days, 180);
  assert.equal(readSeoTrendWindow(new Request('https://x/?days=1'), '2026-12-16').days, 14);
  assert.equal(readSeoTrendWindow(new Request("https://x/?end=2026-12-01'; DROP"), '2026-12-16').end, '2026-12-16');
  assert.equal(readSeoTrendWindow(new Request('https://x/?end=2027-01-01'), '2026-12-16').end, '2026-12-16');
  assert.equal(readSeoTrendWindow(new Request('https://x/?end=2026-12-01'), '2026-12-16').end, '2026-12-01');
  assert.deepEqual(readTrackedKeywords(new Request('https://x/')), DEFAULT_TRACKED_KEYWORDS);
  assert.deepEqual(readTrackedKeywords(new Request('https://x/?kw=MOPX 207,mopx 207,x,%3Cscript%3E')), ['mopx 207', 'script']);
});

test('seo-trend needs a token and never touches D1', async () => {
  const counter = { queries: 0 };
  const res = await call({ DB: d1(database(), counter) }, '/admin/api/seo-trend', '');
  assert.equal(res.status, 401);
  assert.equal(counter.queries, 0);
});

test('the dashboard read index covers every column the summary and Pages queries touch', () => {
  const db = database();
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT page_path, COUNT(*), COUNT(DISTINCT session_id) FROM visitor_events
    WHERE event_type = 'pageview' AND created_at >= '2026-11-16' GROUP BY page_path`).all().map((r) => r.detail).join(' | ');
  assert.match(plan, /COVERING INDEX idx_visitor_events_type_created_cover/);
  assert.match(sql('schema-dashboard-reads-v1.sql'), /idx_visitor_events_type_created_cover/);
});

test('ship log entries are well formed', () => {
  const kinds = new Set(['content', 'seo', 'tech', 'offsite', 'tracking']);
  for (const c of SITE_CHANGES) {
    assert.match(c.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(kinds.has(c.kind), c.label);
    assert.ok(c.label && c.label.length <= 90, c.label);
    assert.ok(!/—/.test(c.label), 'no em dashes');
    assert.ok(Array.isArray(c.pages));
    for (const p of c.pages) assert.match(p, /^\/.*\/$/);
  }
  for (const w of WEEKLY_VISIBILITY) assert.match(w.week, /^\d{4}-\d{2}-\d{2}$/);
});

test('a partial answer is not cached', async (t) => {
  installCache();
  t.after(() => { delete globalThis.caches; });
  const { cachedAdminResponse } = await import('./workers/contact-form/index.js');
  const req = new Request('https://worker.example/admin/api/seo-trend');
  let calls = 0;
  const handler = async () => { calls++; return new Response('{}', { status: 200, headers: { 'X-Partial': '1' } }); };
  await cachedAdminResponse(req, {}, { waitUntil() {} }, async () => true, 60, handler);
  const again = await cachedAdminResponse(req, {}, { waitUntil() {} }, async () => true, 60, handler);
  assert.equal(calls, 2);
  assert.equal(again.headers.get('X-Admin-Cache'), 'miss');
});

test('never a blank dashboard: when live reads are refused, the last saved copy is served and marked', async (t) => {
  installCache();
  t.after(() => { delete globalThis.caches; });
  const { cachedAdminResponse } = await import('./workers/contact-form/index.js');
  const req = () => new Request('https://worker.example/admin/submissions?start=2026-12-01');
  const ctx = { waitUntil() {} };
  const ok = async () => new Response(JSON.stringify({ success: true, data: [{ id: 1 }] }), { status: 200 });
  const first = await cachedAdminResponse(req(), {}, ctx, async () => true, 0, ok);
  assert.equal(first.headers.get('X-Admin-Cache'), 'miss');
  // ttl 0: no short-term cache, the next good read goes live again
  let live = 0;
  await cachedAdminResponse(req(), {}, ctx, async () => true, 0, async () => { live++; return ok(); });
  assert.equal(live, 1);
  // refused by the read meter (throws) -> saved copy
  const refused = async () => { const e = new Error('FORMS_DAILY_READ_SHARE_USED'); e.name = 'ReadShareExhausted'; throw e; };
  const saved = await cachedAdminResponse(req(), {}, ctx, async () => true, 0, refused);
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get('X-Admin-Cache'), 'saved');
  assert.match(saved.headers.get('X-Admin-Stale-At'), /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual((await saved.json()).data, [{ id: 1 }]);
  // a handler that answers 500 -> saved copy too
  const err500 = await cachedAdminResponse(req(), {}, ctx, async () => true, 0, async () => new Response('{}', { status: 500 }));
  assert.equal(err500.headers.get('X-Admin-Cache'), 'saved');
  // still no copy without a token
  const anon = await cachedAdminResponse(req(), {}, ctx, async () => false, 0, refused);
  assert.equal(anon.status, 401);
  // no saved copy for another range -> the refusal goes through
  await assert.rejects(cachedAdminResponse(new Request('https://worker.example/admin/submissions?start=2025-01-01'), {}, ctx, async () => true, 0, refused));
});

test('dashboard reads add nothing to the shared read meter', async () => {
  const { guardedFetch } = await import('./workers/contact-form/index.js');
  const db = database();
  const counter = { queries: 0 };
  const env = { DB: d1(db, counter), DC_ADMIN_TOKEN_HASH: adminHash };
  const res = await guardedFetch(new Request('https://w/admin/submissions', { headers: { Authorization: 'Bearer ' + TOKEN } }), env, { waitUntil() {} });
  assert.equal(res.status, 200);
  const meter = db.prepare("SELECT * FROM usage_meter WHERE kind = 'reads'").all();
  assert.equal(meter.length, 0, 'no usage_meter row touched by a dashboard read');
});
