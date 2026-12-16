// Daily caps for stored form posts and for the owner emails sent when a post could not be stored (owner order 2026-12-04, W5).
//
// Why: the forms database holds leads, calls and visitors in 211 MB of its 500 MB. A form post writes about 25 rows (the lead, its
// indexes, attribution, the visitor profile), so a flood of junk posts would fill the day's 100,000 rows written. Real leads are a
// handful a day, so the caps below are generous for people and a hard wall for floods.
//   1. Stored posts: FORM_STORE_DAILY_DEFAULT a day. Past it a post is not stored, but the owner email still goes out, marked NOT SAVED.
//   2. Those NOT SAVED emails: FORM_NOTSAVED_EMAIL_DAILY_DEFAULT a day. Past it no more emails are sent; ONE summary email says so, and the
//      visitor is told to call or email (the page shows the phone number and a ready mail link).
// Counters live in usage_meter (kinds 'form', 'form-notsaved', 'form-summary'; rows_written holds the count). The counters fail OPEN
// for emails (if D1 cannot count, the email is sent) and closed for storing (if D1 cannot count, it cannot store either).

// Raised 2026-12-16 (owner ruling) from 200 and 40.
export const FORM_STORE_DAILY_DEFAULT = 2000;
export const FORM_NOTSAVED_EMAIL_DAILY_DEFAULT = 400;

const utcDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);
const limit = (env, name, fallback) => {
  const value = Number(env && env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
};

// Adds one to today's counter for `kind` unless it is already at `cap`. Returns 'ok', 'over' or 'unknown' (D1 could not answer).
export async function takeDailySlot(env, kind, cap, now = Date.now()) {
  if (!env.DB) return 'unknown';
  try {
    const result = await env.DB.prepare(`
      INSERT INTO usage_meter (day, kind, rows_written, requests) VALUES (?, ?, 1, 1)
      ON CONFLICT(day, kind) DO UPDATE SET rows_written = rows_written + 1, requests = requests + 1
      WHERE rows_written + 1 <= ?
      RETURNING rows_written
    `).bind(utcDay(now), kind, cap).all();
    return Array.isArray(result.results) && result.results.length === 1 ? 'ok' : 'over';
  } catch (err) {
    console.error('Form meter unavailable:', err && err.message);
    return 'unknown';
  }
}

// True the first time today (the caller then sends the one summary email); false after that or when D1 cannot answer.
async function firstTimeToday(env, kind, now = Date.now()) {
  try {
    const result = await env.DB.prepare(
      `INSERT INTO usage_meter (day, kind, rows_written, requests) VALUES (?, ?, 1, 1) ON CONFLICT(day, kind) DO NOTHING RETURNING kind`
    ).bind(utcDay(now), kind).all();
    return Array.isArray(result.results) && result.results.length === 1;
  } catch { return false; }
}

/** Gate before storing a form post. 'over' means: do not store (the caller emails the owner, marked NOT SAVED). */
export async function takeFormStoreSlot(env, now = Date.now()) {
  return takeDailySlot(env, 'form', limit(env, 'FORM_STORE_DAILY', FORM_STORE_DAILY_DEFAULT), now);
}

/**
 * Gate before sending the owner email for a post that was NOT stored. Returns { send: true } or { send: false, summary: true|false }.
 * `summary` is true once a day, for the call that should send the one summary email.
 */
export async function takeNotSavedEmailSlot(env, now = Date.now()) {
  const slot = await takeDailySlot(env, 'form-notsaved', limit(env, 'FORM_NOTSAVED_EMAIL_DAILY', FORM_NOTSAVED_EMAIL_DAILY_DEFAULT), now);
  if (slot !== 'over') return { send: true, summary: false };
  return { send: false, summary: await firstTimeToday(env, 'form-summary', now) };
}

// Per-caller ceiling for quotes that arrive through the dolphin-mcp Worker (Round 4, job A). dolphin-mcp sends
// X-Dolphin-MCP-Client = first 16 hex characters of SHA-256 of the caller's address (never the raw address). A missing or malformed
// value shares one small bucket, 'mcpq:unknown'. One usage_meter upsert per call (0 rows written once the caller is over).
export const MCP_QUOTES_PER_CALLER_DEFAULT = 3;
const MCP_CLIENT_RE = /^[0-9a-f]{16}$/;
export function mcpClientKind(request) {
  const raw = String((request && request.headers && request.headers.get('X-Dolphin-MCP-Client')) || '').trim().toLowerCase();
  return `mcpq:${MCP_CLIENT_RE.test(raw) ? raw : 'unknown'}`;
}
export async function takeMcpCallerSlot(env, request, now = Date.now()) {
  return takeDailySlot(env, mcpClientKind(request), limit(env, 'MCP_QUOTES_PER_CALLER', MCP_QUOTES_PER_CALLER_DEFAULT), now);
}

export function summaryEmail(env, formKind) {
  const cap = limit(env, 'FORM_NOTSAVED_EMAIL_DAILY', FORM_NOTSAVED_EMAIL_DAILY_DEFAULT);
  const stored = limit(env, 'FORM_STORE_DAILY', FORM_STORE_DAILY_DEFAULT);
  const subject = 'Dolphin: website form limit reached today, further posts are not saved or emailed';
  const text = [
    subject, '',
    `Today the website forms stored ${stored} posts (the daily limit) and emailed ${cap} posts marked NOT SAVED (the daily limit for those emails). This is almost certainly a flood of junk posts, not customers.`,
    `The last post that reached this limit was a ${formKind} form. From now until 00:00 UTC (7 PM Eastern) further posts are refused: the visitor sees a message with the phone number and a ready email to sales@dolphincentrifuge.com, so a real customer can still reach us.`,
    'This is the only email about it today. Calls and email that come in directly are not affected.',
  ].join('\n');
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<div style="font-family:Arial,sans-serif;color:#1f2937;max-width:760px;line-height:1.45;"><h2 style="color:#9f1239;margin:0 0 12px;">${esc(subject)}</h2>${text.split('\n').slice(2).filter(Boolean).map((l) => `<p>${esc(l)}</p>`).join('')}</div>`;
  return { subject, text, html };
}
