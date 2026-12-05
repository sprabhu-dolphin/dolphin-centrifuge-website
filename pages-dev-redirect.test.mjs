import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { pagePaths, strayRules, writeStrayRedirects } from './scripts/build-stray-redirects.mjs';

test('the Pages project runs no Function: the helpers are a Worker on zone routes (round 5, 2026-12-05)', () => {
  assert.equal(existsSync(new URL('./functions', import.meta.url)), false);
  assert.equal(existsSync(new URL('./public/_routes.json', import.meta.url)), false);
  for (const f of ['api/ads-attribution.js', 'central/agent/[[path]].js', 'central/api/[[path]].js', 'mcp/[[path]].js'])
    assert.equal(existsSync(new URL('./workers/site-helpers/handlers/' + f, import.meta.url)), true, f);
  const w = readFileSync(new URL('./workers/site-helpers/index.js', import.meta.url), 'utf8');
  assert.ok(w.includes("'/api/ads-attribution'") && w.includes("'/central/api/'") && w.includes("'/central/agent/'") && w.includes("'/mcp/'"));
});

test('stray /1000 and //1000 rules cover each existing page and nothing else', () => {
  const rules = strayRules(['/decanter-centrifuge/', '/tour/x/']);
  for (const rule of [
    '/decanter-centrifuge/1000 /decanter-centrifuge/ 301',
    '/decanter-centrifuge//1000 /decanter-centrifuge/ 301',
    '/decanter-centrifuge/1000/ /decanter-centrifuge/ 301',
    '/decanter-centrifuge///1000 /decanter-centrifuge/ 301',
    '/tour/x//1000 /tour/x/ 301',
  ]) assert.ok(rules.includes(rule), rule);
  assert.equal(rules.some((r) => r.startsWith('/no-such-page')), false);
  assert.equal(rules.length, 2 * 6);
});

test('generator writes a static rule block ahead of the existing redirects, home page and files skipped', () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'stray-'));
  try {
    fs.mkdirSync(path.join(dist, 'decanter-centrifuge'));
    fs.mkdirSync(path.join(dist, 'tour', 'x'), { recursive: true });
    fs.mkdirSync(path.join(dist, 'images'));
    fs.writeFileSync(path.join(dist, 'index.html'), 'home');
    fs.writeFileSync(path.join(dist, 'decanter-centrifuge', 'index.html'), 'p');
    fs.writeFileSync(path.join(dist, 'tour', 'x', 'index.html'), 'p');
    fs.writeFileSync(path.join(dist, 'images', 'a.webp'), 'i');
    fs.writeFileSync(path.join(dist, '_redirects'), '/old /new 301\n');
    assert.deepEqual(pagePaths(dist), ['/decanter-centrifuge/', '/tour/x/']);
    assert.equal(writeStrayRedirects(dist), 12);
    const out = fs.readFileSync(path.join(dist, '_redirects'), 'utf8');
    assert.ok(out.indexOf('/decanter-centrifuge/1000 ') < out.indexOf('/old /new 301'));
    assert.ok(!out.includes('\n/1000 '));
  } finally {
    fs.rmSync(dist, { recursive: true, force: true });
  }
});
