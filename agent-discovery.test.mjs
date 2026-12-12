import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('robots.txt declares Content Signals for every crawler', () => {
  const robots = read('./public/robots.txt');
  assert.match(robots, /^User-agent: \*\n(?:#.*\n)*Content-Signal: search=yes, ai-input=yes, ai-train=yes\nAllow: \/$/m);
});

test('the RFC 9727 API catalog is valid linkset JSON whose links all point at files the site serves', (t) => {
  const cat = JSON.parse(read('./public/.well-known/api-catalog'));
  assert.ok(Array.isArray(cat.linkset) && cat.linkset.length > 0);
  const headers = read('./public/_headers');
  assert.match(headers, /^\/\.well-known\/api-catalog\n\s+Content-Type: application\/linkset\+json/m);
  assert.match(headers, /^\/\n\s+Link: <\/\.well-known\/api-catalog>; rel="api-catalog"/m);
  if (!existsSync(new URL('./dist/index.html', import.meta.url))) return t.skip('build first to check targets');
  const urls = cat.linkset.flatMap((e) => [e.anchor, ...Object.values(e).filter(Array.isArray).flat().map((l) => l.href)]);
  for (const u of urls) {
    const path = new URL(u).pathname;
    if (path === '/mcp') continue; // served by the dolphin-site-helpers Worker, not the static build
    const file = './dist' + (path.endsWith('/') ? path + 'index.html' : path);
    assert.ok(existsSync(new URL(file, import.meta.url)), path);
  }
});
