// Guards for the public visitor beacons (POST /track/pageview and /track/event).
//
// Owner order 2026-12-04 ("make sure this never ever happens again"): the beacons need no login, and a fresh visitor_id
// writes about 11 D1 rows, so about 9,000 forged requests would use the whole account's 100,000 rows written a day.
// Everything here protects that daily allowance for real form leads and phone calls, which never pass through this file:
//   1. size cap, origin check and bot check (no D1 work for refused requests),
//   2. a per-address rate limit (Cloudflare rate limit binding, costs no D1 rows),
//   3. a hard daily budget of rows written, kept in D1 table usage_meter. One atomic statement checks and adds, so a
//      refused beacon writes nothing and an allowed one costs a single extra row. Also a per-address share
//      (BEACON_ADDRESS_ROWS_DEFAULT) so one address cannot empty the shared budget. Order: read the address row (no write)
//      -> reserve the shared budget -> reserve the address share; a beacon refused by either budget writes nothing.
// Forms and calls are never counted against the budget and never refused because of it.

export const BEACON_DAILY_ROWS_DEFAULT = 9000;
// One address may use at most this many rows of the day's beacon budget (usage_meter kind 'beacon:<12 hex of SHA-256 of the address>').
export const BEACON_ADDRESS_ROWS_DEFAULT = 1000;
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

// Reads the body as a stream and stops once it passes BEACON_MAX_BODY_BYTES bytes, throwing 'too_large' (a missing
// Content-Length cannot make the Worker hold an oversize body in memory).
export async function readBeaconBody(request) {
  if (!request.body) return {};
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > BEACON_MAX_BODY_BYTES) {
      try { await reader.cancel(); } catch { /* the refusal stands either way */ }
      throw new Error('too_large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const text = new TextDecoder().decode(bytes);
  if (!text) return {};
  return JSON.parse(text);
}

export function dailyBudget(env, name, fallback) {
  const value = Number(env && env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

// usage_meter kind for one caller's share: 'beacon:' + first 12 hex of SHA-256 of CF-Connecting-IP ('beacon:unknown' without one).
// The raw address is never stored.
export async function beaconAddressKind(request) {
  const ip = String((request && request.headers && request.headers.get('CF-Connecting-IP')) || '').trim();
  if (!ip) return 'beacon:unknown';
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip)));
  return 'beacon:' + [...digest.slice(0, 6)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The day for which this isolate already knows the budget alert marker exists, so repeat refusals skip the marker query.
let alertMarkedDay = '';

/**
 * Order: (1) READ the caller's share row (no write), refuse with 'address_budget' if this beacon would pass it;
 * (2) reserve the shared daily budget (atomic), refuse with 'daily_budget' if spent; (3) reserve the caller's share (atomic),
 * and if a concurrent beacon from the same address used it up meanwhile, give the shared rows back and refuse 'address_budget'.
 * A beacon refused by either budget writes nothing (apart from the once-a-day alert marker). Returns
 *   { ok: true } | { ok: false, reason: 'address_budget' } | { ok: false, reason: 'daily_budget', firstToday: boolean }.
 * `firstToday` is true for exactly one call per UTC day (insert-or-ignore marker 'beacon-budget-alert', 1 row written once a
 * day), so the caller sends one alert email.
 */
export async function reserveBeaconRows(env, request, rows, now = Date.now()) {
  const addressBudget = dailyBudget(env, 'BEACON_ADDRESS_ROWS_WRITTEN', BEACON_ADDRESS_ROWS_DEFAULT);
  const sharedBudget = dailyBudget(env, 'BEACON_DAILY_ROWS_WRITTEN', BEACON_DAILY_ROWS_DEFAULT);
  const addressKind = await beaconAddressKind(request);
  const day = utcDay(now);
  if (!env.DB) return { ok: false, reason: 'address_budget' };
  try {
    const row = await env.DB.prepare(`SELECT rows_written FROM usage_meter WHERE day = ? AND kind = ?`).bind(day, addressKind).first();
    const used = row ? Number(row.rows_written) || 0 : 0;
    if (used + rows > addressBudget) return { ok: false, reason: 'address_budget' };
  } catch (err) {
    console.error('Beacon meter unavailable:', err && err.message);
    return { ok: false, reason: 'address_budget' };
  }
  if (!(await reserveDailyRows(env, 'beacon', rows, sharedBudget, now))) {
    return { ok: false, reason: 'daily_budget', firstToday: await markBudgetAlert(env, now) };
  }
  if (await reserveDailyRows(env, addressKind, rows, addressBudget, now)) return { ok: true };
  try {
    await env.DB.prepare(`UPDATE usage_meter SET rows_written = rows_written - ? WHERE day = ? AND kind = 'beacon'`).bind(rows, day).run();
  } catch { /* best effort: the shared budget stays slightly high, which is the safe side */ }
  return { ok: false, reason: 'address_budget' };
}

// Atomic insert-or-ignore marker, set BEFORE the email goes out so two concurrent beacons cannot both send. False on D1 errors.
async function markBudgetAlert(env, now) {
  const day = utcDay(now);
  if (alertMarkedDay === day || !env.DB) return false;
  try {
    const result = await env.DB.prepare(
      `INSERT INTO usage_meter (day, kind, rows_written, requests) VALUES (?, 'beacon-budget-alert', 1, 1)
       ON CONFLICT(day, kind) DO NOTHING RETURNING kind`
    ).bind(day).all();
    alertMarkedDay = day;
    return Array.isArray(result.results) && result.results.length === 1;
  } catch { return false; }
}

// Test hook: forget the isolate's marker cache.
export function resetBeaconAlertCache() { alertMarkedDay = ''; }

// Today's shared beacon total (one row read). null when D1 cannot answer.
export async function beaconRowsUsed(env, now = Date.now()) {
  try {
    const row = await env.DB.prepare(`SELECT rows_written FROM usage_meter WHERE day = ? AND kind = 'beacon'`).bind(utcDay(now)).first();
    return row ? Number(row.rows_written) || 0 : 0;
  } catch { return null; }
}

export function beaconBudgetEmail(env, used, now = Date.now()) {
  const limit = dailyBudget(env, 'BEACON_DAILY_ROWS_WRITTEN', BEACON_DAILY_ROWS_DEFAULT);
  const day = utcDay(now);
  const subject = `Dolphin: website page-view recording stopped for ${day} at its daily limit`;
  const text = [
    subject, '',
    `Page-view and click recording for visitors reached its daily limit on ${day} (UTC) and stopped until 00:00 UTC (7 PM Eastern).`,
    `Used: ${used === null ? 'unknown' : used.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')} rows.`,
    'Nothing else is affected: form leads and phone calls are still saved and emailed as usual.',
    'This is the only email about it today.',
  ].join('\n');
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<div style="font-family:Arial,sans-serif;color:#1f2937;max-width:760px;line-height:1.45;"><h2 style="color:#9f1239;margin:0 0 12px;">${esc(subject)}</h2>${text.split('\n').slice(2).filter(Boolean).map((l) => `<p>${esc(l)}</p>`).join('')}</div>`;
  return { subject, text, html };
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
