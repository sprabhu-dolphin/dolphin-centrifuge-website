// Daily count of stored form posts (owner rulings 2026-12-16: raised to 2,000; nothing is ever thrown away).
//
// A form post writes about 25 D1 rows (the lead, its indexes, attribution, the visitor profile). Past FORM_STORE_DAILY_DEFAULT stored
// posts in a UTC day a post is not stored, but the owner email ALWAYS still goes out, marked NOT SAVED (there is no cap on those
// emails), so no request is lost. The counter lives in usage_meter (kind 'form'; rows_written holds the count). If D1 cannot count,
// the Worker still tries to store the post.
export const FORM_STORE_DAILY_DEFAULT = 2000;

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

/** Before storing a form post. 'over' means: do not store (the caller still emails the owner, marked NOT SAVED). */
export async function takeFormStoreSlot(env, now = Date.now()) {
  return takeDailySlot(env, 'form', limit(env, 'FORM_STORE_DAILY', FORM_STORE_DAILY_DEFAULT), now);
}

// Per-caller count of quotes that arrive through the dolphin-mcp Worker. Owner ruling 2026-12-16: past it a quote is NOT refused,
// only marked SUSPECT (index.js). dolphin-mcp sends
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
