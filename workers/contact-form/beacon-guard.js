// Guards for the public visitor beacons (POST /track/pageview and /track/event).
//
// Owner order 2026-12-04 ("make sure this never ever happens again"): the beacons need no login, and a fresh visitor_id
// writes about 11 D1 rows, so about 9,000 forged requests would use the whole account's 100,000 rows written a day.
// Everything here protects that daily allowance for real form leads and phone calls, which never pass through this file:
//   1. size cap, origin check and bot check (no D1 work for refused requests),
//   2. a per-address rate limit (Cloudflare rate limit binding, costs no D1 rows),
//   3. a hard daily budget of rows written, kept in D1 table usage_meter. One atomic statement checks and adds, so a
//      refused beacon writes nothing and an allowed one costs a single extra row.
// Forms and calls are never counted against the budget and never refused because of it.

export const BEACON_DAILY_ROWS_DEFAULT = 12000;
export const BEACON_ALERT_DAILY_DEFAULT = 50;
export const BEACON_MAX_BODY_BYTES = 32768;
// Rows written per beacon, worst case for each kind (D1 counts one row per index entry changed):
// new pageview/event = 1 row + 3 index entries + 1 sequence row; new profile = 1 row + 1 key index + 5 index entries.
export const ROWS_NEW_VISITOR = 12;
// Known visitor: event row set (5) + profile update (row + last_seen index delete and insert) = about 7.
export const ROWS_KNOWN_VISITOR = 7;

const ALLOWED_ORIGINS = new Set(['https://dolphincentrifuge.com', 'https://www.dolphincentrifuge.com']);
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const BOT_USER_AGENT = /bot|crawl|spider|slurp|headless|phantom|lighthouse|pagespeed|python|curl|wget|go-http|java\/|okhttp|axios|node-fetch|undici|scrapy|httpclient|libwww|postman|insomnia/i;
const VISITOR_ID = /^[A-Za-z0-9_.:-]{8,140}$/;

export const utcDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

export function isAllowedBeaconOrigin(request) {
  const origin = request.headers.get('Origin') || '';
  if (origin) return ALLOWED_ORIGINS.has(origin) || LOCAL_ORIGIN.test(origin);
  // sendBeacon always sends Origin; a browser fetch fallback sends it too. A request with neither is not a page.
  const referer = request.headers.get('Referer') || '';
  return [...ALLOWED_ORIGINS].some((allowed) => referer.startsWith(allowed + '/'));
}

export function looksLikeBot(request) {
  const userAgent = request.headers.get('User-Agent') || '';
  if (!userAgent) return true;
  if (BOT_USER_AGENT.test(userAgent)) return true;
  return Boolean(request.cf && request.cf.verifiedBotCategory);
}

export const isWellFormedVisitorId = (value) => VISITOR_ID.test(String(value || ''));

// Returns { ok: true } or { ok: false, status, reason }. Costs no D1 rows.
export async function checkBeaconRequest(request, env) {
  const length = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(length) && length > BEACON_MAX_BODY_BYTES) return { ok: false, status: 413, reason: 'too_large' };
  if (!isAllowedBeaconOrigin(request)) return { ok: false, status: 403, reason: 'origin' };
  if (looksLikeBot(request)) return { ok: false, status: 403, reason: 'bot' };
  if (env.BEACON_LIMIT && typeof env.BEACON_LIMIT.limit === 'function') {
    const key = request.headers.get('CF-Connecting-IP') || 'unknown';
    try {
      const { success } = await env.BEACON_LIMIT.limit({ key });
      if (!success) return { ok: false, status: 429, reason: 'rate' };
    } catch { /* the limiter is a courtesy; the daily budget below is the real guard */ }
  }
  return { ok: true };
}

// Reads at most BEACON_MAX_BODY_BYTES characters; throws 'too_large' past that (a missing Content-Length cannot dodge the cap).
export async function readBeaconBody(request) {
  const text = await request.text();
  if (text.length > BEACON_MAX_BODY_BYTES) throw new Error('too_large');
  if (!text) return {};
  return JSON.parse(text);
}

export function dailyBudget(env, name, fallback) {
  const value = Number(env && env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

// Atomically adds `rows` to today's meter for `kind` unless that would pass `budget`. True when the work may go ahead.
// Fails closed: if D1 cannot answer, the beacon is not recorded (the same D1 would refuse the beacon's own writes).
export async function reserveDailyRows(env, kind, rows, budget, now = Date.now()) {
  if (!env.DB) return false;
  try {
    const result = await env.DB.prepare(`
      INSERT INTO usage_meter (day, kind, rows_written, requests) VALUES (?, ?, ?, 1)
      ON CONFLICT(day, kind) DO UPDATE SET
        rows_written = rows_written + excluded.rows_written,
        requests = requests + 1
      WHERE rows_written + excluded.rows_written <= ?
      RETURNING rows_written
    `).bind(utcDay(now), kind, rows, budget).all();
    return Array.isArray(result.results) && result.results.length === 1;
  } catch (err) {
    console.error('Beacon meter unavailable:', err && err.message);
    return false;
  }
}
