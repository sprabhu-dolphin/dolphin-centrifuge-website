import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { PAGES_ENTRY_EXIT_SQL, splitEntryExit } from './index.js';

// Entry and exit pages used two window-function scans. They now come from one grouped statement.
// This checks the new statement gives exactly the old numbers on random data, including same-second ties.
const OLD_TOP = `SELECT page_path AS page, COUNT(*) AS pageviews, COUNT(DISTINCT session_id) AS sessions
  FROM visitor_events WHERE event_type = 'pageview' GROUP BY page_path`;
const OLD_ENTRY = `WITH ranked AS (SELECT session_id, page_path, COUNT(*) OVER (PARTITION BY session_id) AS pv_count,
  ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at ASC, id ASC) AS rn FROM visitor_events WHERE event_type = 'pageview')
  SELECT page_path AS page, COUNT(*) AS sessions, SUM(CASE WHEN pv_count = 1 THEN 1 ELSE 0 END) AS bounced FROM ranked WHERE rn = 1 GROUP BY page_path`;
const OLD_EXIT = `WITH ranked AS (SELECT session_id, page_path, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at DESC, id DESC) AS rn
  FROM visitor_events WHERE event_type = 'pageview') SELECT page_path AS page, COUNT(*) AS sessions FROM ranked WHERE rn = 1 GROUP BY page_path`;

function seeded(seed) { return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); }
const asMap = (rows, keys) => new Map(rows.map(r => [r.page, keys.map(k => Number(r[k]))]));

for (const seed of [1, 7, 42, 2026, 5, 99, 314, 777]) {
  test(`pages summary matches the old SQL (seed ${seed})`, () => {
    const rnd = seeded(seed);
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE visitor_events (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT, session_id TEXT, event_type TEXT, page_path TEXT)`);
    const ins = db.prepare('INSERT INTO visitor_events (created_at, session_id, event_type, page_path) VALUES (?, ?, ?, ?)');
    for (let i = 0; i < 3000; i++) {
      // Few distinct seconds so many events share created_at: the id tie-break must match too.
      const t = `2026-12-${String(1 + Math.floor(rnd() * 3)).padStart(2, '0')}T10:00:0${Math.floor(rnd() * 4)}Z`;
      ins.run(t, `s${Math.floor(rnd() * (seed % 2 ? 2500 : 400))}`, rnd() < 0.9 ? 'pageview' : 'click', `/p${Math.floor(rnd() * 30)}/${seed > 300 ? '?q=a|b' : ''}`);
    }
    const got = splitEntryExit(db.prepare(PAGES_ENTRY_EXIT_SQL("event_type = 'pageview'")).all());
    // Fewer than 50 pages, so every page is present and the comparison is complete.
    assert.deepEqual(asMap(got.entry, ['sessions', 'bounced']), asMap(db.prepare(OLD_ENTRY).all(), ['sessions', 'bounced']));
    assert.deepEqual(asMap(got.exit, ['sessions']), asMap(db.prepare(OLD_EXIT).all(), ['sessions']));
    // Sorted by sessions, most first.
    for (const list of [got.entry, got.exit]) for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].sessions >= list[i].sessions);
  });
}

test('entry and exit keep the top 50, most sessions first', () => {
  const rows = [];
  for (let i = 0; i < 80; i++) rows.push({ kind: 'entry', page: `/p${i}/`, sessions: i, bounced: 1 }, { kind: 'exit', page: `/p${i}/`, sessions: i, bounced: 0 });
  const got = splitEntryExit(rows);
  assert.equal(got.entry.length, 50);
  assert.equal(got.exit.length, 50);
  assert.equal(got.entry[0].page, '/p79/');
  assert.equal(got.exit[0].sessions, 79);
});

test('a shorter timestamp still sorts first within a session', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE visitor_events (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT, session_id TEXT, event_type TEXT, page_path TEXT)`);
  const ins = db.prepare('INSERT INTO visitor_events (created_at, session_id, event_type, page_path) VALUES (?, ?, ?, ?)');
  ins.run('2026-12-01T10:00:00.5Z', 'a', 'pageview', '/later/');
  ins.run('2026-12-01T10:00:00', 'a', 'pageview', '/first/');
  const got = splitEntryExit(db.prepare(PAGES_ENTRY_EXIT_SQL("event_type = 'pageview'")).all());
  assert.equal(got.entry[0].page, db.prepare(OLD_ENTRY).get().page);
  assert.equal(got.exit[0].page, db.prepare(OLD_EXIT).get().page);
});
