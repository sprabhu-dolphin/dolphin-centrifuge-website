import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The pages.dev copies (production alias and previews) carry noindex so only dolphincentrifuge.com is indexed.
test('pages.dev hosts send X-Robots-Tag: noindex and the real domain does not', () => {
  const headers = readFileSync(new URL('./public/_headers', import.meta.url), 'utf8');
  // Parse into { pattern: [header lines] } the way Pages reads the file: an unindented line opens a rule.
  const rules = new Map();
  let current = null;
  for (const line of headers.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (/^\S/.test(line)) { current = line.trim(); rules.set(current, []); } else if (current) rules.get(current).push(line.trim());
  }
  for (const host of ['https://:project.pages.dev/*', 'https://:version.:project.pages.dev/*'])
    assert.deepEqual(rules.get(host), ['X-Robots-Tag: noindex'], host);
  assert.ok(!rules.get('/*').some((h) => /^X-Robots-Tag/i.test(h)), 'the site-wide /* rule must stay indexable');
  assert.ok(![...rules.keys()].some((k) => k.includes('dolphincentrifuge.com')), 'no host rule for the real domain');
});
