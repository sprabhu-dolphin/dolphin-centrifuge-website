// Label/value spec tables carry real row headers (owner decision 2026-12-04, audit point P17): every table in the
// built site either has a <thead> or starts every <tbody> row with <th scope="row">. Run after `npm run build`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const DIST = 'dist';

// Tables that are neither a thead table nor a label/value table (path under dist, forward slashes).
const ALLOWED = new Map([
  // Comparison grid: its header row is made of <th> cells inside <tbody> (no <thead>), values follow per column.
  ['three-phase-decanter/index.html', 'header row of <th> inside <tbody>; column headers pair the values'],
]);

function* htmlFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (relative(DIST, p).split(sep)[0] === 'admin') continue;
      yield* htmlFiles(p);
    } else if (e.name.endsWith('.html')) yield p;
  }
}

test('every table has a thead or a row header as the first cell of every row', { skip: !existsSync(DIST) && 'run npm run build first' }, () => {
  const problems = [];
  let tables = 0, rowHeaderTables = 0;
  for (const file of htmlFiles(DIST)) {
    const key = relative(DIST, file).split(sep).join('/');
    const html = readFileSync(file, 'utf8');
    for (const [table] of html.matchAll(/<table\b[\s\S]*?<\/table>/g)) {
      tables++;
      if (/<thead\b/.test(table)) continue;
      if (ALLOWED.has(key)) continue;
      const rows = [...table.matchAll(/<tr\b[\s\S]*?<\/tr>/g)].map((r) => r[0]);
      const bad = rows.filter((r) => !/^<tr[^>]*>\s*<th scope="row"[\s>]/.test(r));
      if (!rows.length || bad.length) problems.push(`${key}: ${bad.length || 'no'} row(s) without a row header, e.g. ${(bad[0] || table).slice(0, 120).replace(/\s+/g, ' ')}`);
      else rowHeaderTables++;
    }
  }
  assert.ok(tables > 200, `expected the site's tables, found ${tables}`);
  assert.ok(rowHeaderTables > 60, `expected row-header tables, found ${rowHeaderTables}`);
  assert.deepEqual(problems, []);
});

test('the allow-list only names pages that still hold a table', { skip: !existsSync(DIST) && 'run npm run build first' }, () => {
  for (const key of ALLOWED.keys()) {
    assert.match(readFileSync(join(DIST, key), 'utf8'), /<table\b/, `${key} no longer has a table; drop it from ALLOWED`);
  }
});
