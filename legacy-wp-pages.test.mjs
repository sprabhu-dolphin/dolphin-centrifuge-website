import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

// Every published WordPress page or post in the 2026-04-13 export resolves on the new site: it is a built page or
// has a redirect whose target is a built page. Utility pages (thank-you, test, sample) are allowed to 404.
const ALLOWED_404 = new Set(['/thank-you/', '/centrifuge-parts-thank-you/', '/sample-page/', '/test/', '/test-2/']);

test('published WordPress pages and posts all resolve on the new site', (t) => {
  if (!existsSync(new URL('./dist/index.html', import.meta.url))) return t.skip('run npm run build first');
  const xml = readFileSync(new URL('./alfalavalcentrifugesystems-fromdolphincentrifuge.WordPress.2026-04-13.xml', import.meta.url), 'utf8');
  const rules = new Map();
  for (const line of readFileSync(new URL('./dist/_redirects', import.meta.url), 'utf8').split('\n')) {
    const [from, to] = line.trim().split(/\s+/);
    if (from && to && !from.startsWith('#') && !rules.has(from)) rules.set(from, to);
  }
  const built = (p) => existsSync(new URL('./dist' + p + (p.endsWith('/') ? 'index.html' : ''), import.meta.url));
  const missing = [];
  for (const item of xml.split('<item>').slice(1)) {
    if (!/<wp:post_type><!\[CDATA\[(page|post)\]\]>/.test(item) || !/<wp:status><!\[CDATA\[publish\]\]>/.test(item)) continue;
    const path = item.match(/<link>https?:\/\/[^/]+(\/[^<]*)<\/link>/)?.[1] ?? '/';
    if (path.includes('?') || ALLOWED_404.has(path)) continue;
    const to = rules.get(path) ?? rules.get(path.replace(/\/$/, ''));
    if (built(path) || (to && (to.startsWith('http') || built(to)))) continue;
    missing.push(path);
  }
  assert.deepEqual(missing, []);
});
