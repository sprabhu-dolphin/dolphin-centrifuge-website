// Owner ruling 2026-11-30: no repair prices anywhere on the website (see LEGACY-BODY-FIDELITY.md, rule 5).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const roots = ['src', 'public', 'scripts', 'workers/dolphin-mcp/src'];
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'images') walk(p); }
    else if (/\.(astro|mjs|js|ts|json|txt|md)$/.test(e.name)) files.push(p);
  }
})('.');

test('no page, feed or data file states what a repair, rebuild or overhaul costs', () => {
  const bad = [];
  const rules = [
    /single-machine repair/i,
    /repair (cost|price)s? table/i,
    /typical costs to repair/i,
    /complete rebuild are/i,
    /Complete Rebuild<\/th>/i,
    /repair[^.<>]{0,140}\$\s?\d/i,
    /(rebuild|overhaul)[^.<>]{0,140}\$\s?\d/i,
  ];
  for (const f of files) {
    const rel = f.split(path.sep).join('/').replace(/^\.\//, '');
    if (!roots.some((r) => rel.startsWith(r + '/'))) continue;
    if (rel === 'no-repair-prices.test.mjs') continue;
    const s = fs.readFileSync(f, 'utf8');
    for (const re of rules) { const m = s.match(re); if (m) bad.push(`${rel}: ${m[0].slice(0, 80)}`); }
  }
  assert.deepEqual(bad, []);
});
