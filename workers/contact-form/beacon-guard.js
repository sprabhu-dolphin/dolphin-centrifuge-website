// Checks for the public visitor beacons (POST /track/pageview and /track/event).
//
// Owner ruling 2026-12-16: no caps on page-view and click recording. The old daily row budget, per-address share, per-minute
// rate limit and budget alert email are gone. What stays are checks that a request comes from a real page on the site:
//   size (BEACON_MAX_BODY_BYTES), origin (dolphincentrifuge.com) and bot user agents. Floods are stopped at the Cloudflare edge
//   (the zone's flood-guard rate-limit rule, which the owner chose to keep).
// Forms and phone calls never pass through this file.

export const BEACON_MAX_BODY_BYTES = 32768;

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
  // Owner ruling 2026-12-16: no per-address rate limit on beacons (the Cloudflare flood guard still stops floods at the edge).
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
