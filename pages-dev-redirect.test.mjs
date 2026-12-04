import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { pagePaths, strayRules, writeStrayRedirects } from './scripts/build-stray-redirects.mjs';

test('only the real Function paths run a Function: no catch-all route, no middleware', () => {
  const routes = JSON.parse(readFileSync(new URL('./public/_routes.json', import.meta.url), 'utf8'));
  assert.deepEqual(routes.include, ['/central/api/*', '/central/agent/*', '/wp-content/uploads/*', '/api/ads-attribution', '/mcp', '/mcp/*']);
  assert.deepEqual(routes.exclude, []);
  assert.equal(existsSync(new URL('./functions/_middleware.js', import.meta.url)), false);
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
