import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { orderRedirects, MAX_DYNAMIC, MAX_STATIC } from './scripts/order-redirects.mjs';

test('static rules come first, dynamic after, each group keeps its order, comments dropped', () => {
  const r = orderRedirects('# c\n/a /b 301\n/x/* /y/:splat 301\n\n/c /d 301\n/p/:id /q/:id 301\n');
  const lines = r.text.split('\n').filter((l) => l && !l.startsWith('#'));
  assert.deepEqual(lines, ['/a /b 301', '/c /d 301', '/x/* /y/:splat 301', '/p/:id /q/:id 301']);
  assert.equal(r.staticCount, 2);
  assert.equal(r.dynamicCount, 2);
});

test('the real public/_redirects stays inside both Cloudflare limits once ordered', () => {
  const r = orderRedirects(readFileSync(new URL('./public/_redirects', import.meta.url), 'utf8'));
  assert.ok(r.dynamicCount <= MAX_DYNAMIC, `dynamic ${r.dynamicCount}`);
  assert.ok(r.staticCount <= MAX_STATIC - 1000, `static ${r.staticCount} leaves room for the generated stray rules`);
});

test('too many dynamic rules fails the build instead of skipping rules silently', () => {
  const many = Array.from({ length: MAX_DYNAMIC + 1 }, (_, i) => `/w${i}/* /t/:splat 301`).join('\n');
  assert.throws(() => orderRedirects(many), /dynamic rules, limit 100/);
});
