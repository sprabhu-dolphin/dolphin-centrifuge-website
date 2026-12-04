// Database size alarm (owner order 2026-12-04). The daily cron reads the forms database size from Cloudflare's own figure in
// a D1 reply (meta.size_after of a statement that touches no table: 0 rows read, 0 rows written) and emails sales once when
// the database passes 300, 400 and 450 MB. The limit for one D1 database is 500 MB. "Once per level" is kept in usage_meter
// (day = 'size-alert', kind = the level), so each level costs one row written, ever.

export const SIZE_ALERT_LEVELS_MB = [300, 400, 450];
export const D1_LIMIT_MB = 500;
const MB = 1000000; // decimal megabytes: warns slightly early rather than late

// Cloudflare's own size figure, in bytes. null when D1 does not report one.
export async function readDatabaseSizeBytes(env) {
  const result = await env.DB.prepare('SELECT 1 AS size_probe').run();
  const size = Number(result && result.meta && result.meta.size_after);
  return Number.isFinite(size) && size > 0 ? size : null;
}

// Marks a level as announced. True only the first time (the caller then sends the email).
async function markLevel(env, level) {
  const result = await env.DB.prepare(
    `INSERT INTO usage_meter (day, kind, rows_written, requests) VALUES ('size-alert', ?, 1, 1)
     ON CONFLICT(day, kind) DO NOTHING RETURNING kind`
  ).bind(String(level)).all();
  return Array.isArray(result.results) && result.results.length === 1;
}
async function unmarkLevel(env, level) {
  await env.DB.prepare(`DELETE FROM usage_meter WHERE day = 'size-alert' AND kind = ?`).bind(String(level)).run();
}

// send(subject, text, html) must return true when the email was accepted. Returns { sizeMb, level, emailed }.
export async function checkDatabaseSize(env, send, { dashboardUrl = '' } = {}) {
  if (!env.DB) return { sizeMb: null, level: null, emailed: false };
  const bytes = await readDatabaseSizeBytes(env);
  if (bytes === null) return { sizeMb: null, level: null, emailed: false };
  const sizeMb = bytes / MB;
  const crossed = SIZE_ALERT_LEVELS_MB.filter((level) => sizeMb >= level);
  if (!crossed.length) return { sizeMb, level: null, emailed: false };

  // A jump over two levels at once sends one email, for the highest; the lower levels are marked as announced too.
  const highest = crossed[crossed.length - 1];
  for (const level of crossed.slice(0, -1)) await markLevel(env, level);
  if (!(await markLevel(env, highest))) return { sizeMb, level: highest, emailed: false };

  const shown = Math.round(sizeMb);
  const left = Math.max(0, D1_LIMIT_MB - shown);
  const subject = `Dolphin: the forms database is ${shown} MB of its ${D1_LIMIT_MB} MB limit`;
  const text = [
    subject, '',
    `The leads, calls and visitor database (dolphin-submissions) has passed ${highest} MB. It is ${shown} MB now, ${left} MB below the ${D1_LIMIT_MB} MB limit for one database.`,
    'When it is full the database refuses new rows: form leads and phone calls would still be emailed marked NOT SAVED, but they would not appear in the dashboard.',
    'Visitor page views are most of the growth. The retention proposal in the shared notes (M3) says how to stop it; it needs your three periods before anything is deleted.',
    dashboardUrl ? `\nDashboard: ${dashboardUrl}` : '',
  ].filter((line, index, all) => line !== '' || (index > 0 && all[index - 1] !== '')).join('\n');
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<div style="font-family:Arial,sans-serif;color:#1f2937;max-width:760px;line-height:1.45;"><h2 style="color:#9f1239;margin:0 0 12px;">${esc(subject)}</h2>${text.split('\n').slice(2).filter(Boolean).map((line) => `<p>${esc(line)}</p>`).join('')}</div>`;

  let emailed = false;
  try { emailed = Boolean(await send(subject, text, html)); } catch { emailed = false; }
  // A failed send must not use up the level: unmark it so tomorrow's run tries again.
  if (!emailed) await unmarkLevel(env, highest);
  return { sizeMb, level: highest, emailed };
}

// ── Every database on the account (owner order 2026-12-04, W5) ───────────────────────────────────────────────────────────
// The same three levels, for every D1 database the account holds. Each database is reached through a binding of this Worker that
// is used for one thing only: `SELECT 1`, which reads no table. "Announced once per level" is kept in the forms database
// (usage_meter, day = 'size-alert'); the forms database keeps its old marker names so levels already announced stay announced.
export const WATCHED_DATABASES = [
  { name: 'dolphin-submissions', binding: 'DB', markerPrefix: '' },
  { name: 'dolphin-email-tracker', binding: 'DB_TRACKER', markerPrefix: 'dolphin-email-tracker:' },
  { name: 'dolphin-central-knowledge', binding: 'DB_CENTRAL', markerPrefix: 'dolphin-central-knowledge:' },
  { name: 'dip-quotes', binding: 'DB_DIP', markerPrefix: 'dip-quotes:' },
  { name: 'paperclip_phase1', binding: 'DB_PAPERCLIP', markerPrefix: 'paperclip_phase1:' },
];
export const ACCOUNT_STORAGE_LIMIT_MB = 5000;

async function probeSize(binding) {
  const result = await binding.prepare('SELECT 1 AS size_probe').run();
  const size = Number(result && result.meta && result.meta.size_after);
  return Number.isFinite(size) && size > 0 ? size : null;
}

// Returns { sizes: [{ name, sizeMb|null, level|null }], totalMb, emailed }. One email lists every database that newly passed a level.
export async function checkAllDatabaseSizes(env, send, { dashboardUrl = '', databases = WATCHED_DATABASES } = {}) {
  if (!env.DB) return { sizes: [], totalMb: null, emailed: false };
  const sizes = [];
  const fresh = []; // { db, highest, sizeMb, markers: [kinds that this run marked] }
  for (const db of databases) {
    const binding = env[db.binding];
    if (!binding) { sizes.push({ name: db.name, sizeMb: null, level: null, missing: true }); continue; }
    let bytes = null;
    try { bytes = await probeSize(binding); } catch { bytes = null; }
    if (bytes === null) { sizes.push({ name: db.name, sizeMb: null, level: null }); continue; }
    const sizeMb = bytes / MB;
    const crossed = SIZE_ALERT_LEVELS_MB.filter((level) => sizeMb >= level);
    const highest = crossed.length ? crossed[crossed.length - 1] : null;
    sizes.push({ name: db.name, sizeMb, level: highest });
    if (!highest) continue;
    for (const level of crossed.slice(0, -1)) await markLevel(env, db.markerPrefix + level);
    if (await markLevel(env, db.markerPrefix + highest)) fresh.push({ db, highest, sizeMb });
  }
  const totalMb = sizes.reduce((sum, s) => sum + (s.sizeMb || 0), 0);
  if (!fresh.length) return { sizes, totalMb, emailed: false };

  const lines = fresh.map(({ db, highest, sizeMb }) => `${db.name}: ${Math.round(sizeMb)} MB, passed ${highest} MB (limit ${D1_LIMIT_MB} MB for one database)`);
  const subject = fresh.length === 1
    ? `Dolphin: ${fresh[0].db.name} is ${Math.round(fresh[0].sizeMb)} MB of its ${D1_LIMIT_MB} MB limit`
    : `Dolphin: ${fresh.length} databases passed a size level`;
  const text = [
    subject, '',
    ...lines, '',
    'All databases on the Cloudflare account now: ' + sizes.map((s) => `${s.name} ${s.sizeMb === null ? 'unknown' : Math.round(s.sizeMb) + ' MB'}`).join(', ') + `. Together ${Math.round(totalMb)} MB of the ${ACCOUNT_STORAGE_LIMIT_MB} MB the free plan allows for all databases.`,
    'A full database refuses new rows. Nothing is deleted automatically; deleting needs the owner\'s periods (M3 in the shared notes).',
    dashboardUrl ? `Dashboard: ${dashboardUrl}` : '',
  ].filter((line, index, all) => line !== '' || (index > 0 && all[index - 1] !== '')).join('\n');
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<div style="font-family:Arial,sans-serif;color:#1f2937;max-width:760px;line-height:1.45;"><h2 style="color:#9f1239;margin:0 0 12px;">${esc(subject)}</h2>${text.split('\n').slice(2).filter(Boolean).map((line) => `<p>${esc(line)}</p>`).join('')}</div>`;
  let emailed = false;
  try { emailed = Boolean(await send(subject, text, html)); } catch { emailed = false; }
  // A failed send must not use up the levels: unmark the highest of each so tomorrow's run tries again.
  if (!emailed) for (const { db, highest } of fresh) await unmarkLevel(env, db.markerPrefix + highest);
  return { sizes, totalMb, emailed };
}
