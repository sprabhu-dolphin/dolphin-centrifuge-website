// The forms Worker's own share of the account's free daily D1 reads (owner order 2026-12-04, W1/W5). Same pattern as the other Workers:
// every D1 query goes through meteredD1, which adds D1's own per-query count (meta.rows_read) to today's total and, where enforcement
// is on (dashboard routes and the visitor beacons), refuses the next query once this Worker has read DAILY_ROWS_READ_DEFAULT rows today.
// Form posts, phone calls and the lead monitor are only recorded, never refused. The day is the UTC day (resets at 00:00 UTC).
// The shared total lives in usage_meter (kind 'reads', column rows_written holds the rows read), flushed in one upsert per 200 rows or 30 s.

// Raised 2026-12-16 (owner: never lock me out of my own dashboard). The account's free D1 allowance is about 5,000,000 rows read a
// day across every database; Central keeps 150,000. Normal dashboard use is now tiny (edge cache, lazy Pages report, covering index).
export const DAILY_ROWS_READ_DEFAULT = 2500000;
// The dashboard (/admin*) is refused earlier, so heavy dashboard use leaves the last 500,000 rows of the share to the beacons.
// Even then the owner is not locked out: index.js serves the last saved copy of every dashboard list (cachedAdminResponse).
export const DASHBOARD_ROWS_READ_DEFAULT = 2000000;
export const READ_KIND = 'reads';
export const FLUSH_ROWS = 200;
export const FLUSH_MS = 30000;
export class ReadShareExhausted extends Error {
  constructor() { super('FORMS_DAILY_READ_SHARE_USED'); this.name = 'ReadShareExhausted'; }
}

const utcDay = (now) => new Date(now).toISOString().slice(0, 10);

// One state per D1 binding (the binding object lives as long as the isolate), so reads add up across the requests an isolate serves
// and reach the shared total in one upsert per FLUSH_ROWS rows or FLUSH_MS, not one per request.
const STATES = new WeakMap();

export function createReadMeter(rawDb, { budget = DAILY_ROWS_READ_DEFAULT, now = () => Date.now() } = {}) {
  let state = STATES.get(rawDb);
  if (!state) { state = { day: '', shared: 0, pending: 0, checkedAt: 0, flushing: null }; STATES.set(rawDb, state); }

  async function flush() {
    if (state.flushing) return state.flushing;
    const today = utcDay(now());
    const rows = state.pending;
    state.pending = 0;
    state.flushing = (async () => {
      try {
        // Nothing to add: read the shared total (1 row read, 0 written). Otherwise one upsert that returns the new total.
        const result = rows === 0
          ? await rawDb.prepare('SELECT rows_written FROM usage_meter WHERE day = ?1 AND kind = ?2').bind(today, READ_KIND).all()
          : await rawDb.prepare(`
            INSERT INTO usage_meter (day, kind, rows_written, requests) VALUES (?1, ?2, ?3, 1)
            ON CONFLICT(day, kind) DO UPDATE SET rows_written = rows_written + excluded.rows_written, requests = requests + 1
            RETURNING rows_written
          `).bind(today, READ_KIND, rows).all();
        state.shared = Number(result?.results?.[0]?.rows_written) || (rows === 0 ? 0 : state.shared);
        state.day = today;
        state.checkedAt = now();
      } catch (err) {
        // D1 refused the meter write. Keep the rows so they are not lost; the isolate still counts them locally.
        state.pending += rows;
        state.checkedAt = now();
        console.error('Read meter flush failed:', err && err.message);
      } finally { state.flushing = null; }
    })();
    return state.flushing;
  }

  async function refreshIfStale() {
    const t = now();
    if (state.day !== utcDay(t)) { state.day = utcDay(t); state.shared = 0; state.pending = 0; state.checkedAt = 0; }
    if (t - state.checkedAt >= FLUSH_MS || state.pending >= FLUSH_ROWS) await flush();
  }

  return {
    state,
    flush,
    /** Throws ReadShareExhausted when today's share is used up. */
    async check() {
      await refreshIfStale();
      if (state.shared + state.pending >= budget) throw new ReadShareExhausted();
    },
    add(rowsRead) { state.pending += Math.max(0, Number(rowsRead) || 0); },
    /** Flush leftovers when the request ends (call inside ctx.waitUntil). */
    async settle() { if (state.pending >= FLUSH_ROWS || (state.pending > 0 && now() - state.checkedAt >= FLUSH_MS)) await flush(); },
  };
}

// A D1-like binding: prepare(sql).bind(...).first()/all()/run() and batch([...]). `enforce` false only records the reads.
export function meteredD1(db, meter, { enforce = true } = {}) {
  if (!db) return db;
  const wrap = (raw) => {
    const exec = async (method) => {
      if (enforce) await meter.check();
      const result = await raw[method]();
      meter.add(result && result.meta && result.meta.rows_read);
      return result;
    };
    return {
      _raw: raw,
      bind: (...values) => wrap(raw.bind(...values)),
      all: () => exec('all'),
      run: () => exec('run'),
      // D1's first() does not return the row counts, so it runs as all(); it reads the same rows.
      first: async () => (await exec('all')).results?.[0] ?? null,
    };
  };
  return {
    prepare: (sql) => wrap(db.prepare(sql)),
    batch: async (statements) => {
      if (enforce) await meter.check();
      const results = await db.batch(statements.map((s) => s._raw || s));
      for (const r of results) meter.add(r && r.meta && r.meta.rows_read);
      return results;
    },
  };
}
