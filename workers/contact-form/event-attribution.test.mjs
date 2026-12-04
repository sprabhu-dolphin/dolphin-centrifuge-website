import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactEventAttribution } from './index.js';

const full = {
  content: 'ad-tag-7', gclid: 'G'.repeat(250), gbraid: '', wbraid: '', msclkid: '', gaClientId: '123.456', gaSessionId: '999',
  firstTouchId: 'ft1', landingPage: 'https://dolphincentrifuge.com/x/?gclid=abc', formName: '',
  // heavy duplicated fields that used to be stored
  rawJson: 'R'.repeat(20000), firstTouchJson: 'F'.repeat(8000), pages: Array.from({ length: 20 }, (_, i) => ({ path: '/p' + i, title: 'T'.repeat(200) })),
};

test('drops rawJson, firstTouchJson and the page trail; keeps what the funnel reads', () => {
  const json = compactEventAttribution(full);
  const parsed = JSON.parse(json);
  assert.equal(parsed.content, 'ad-tag-7');
  assert.equal(parsed.rawJson, undefined); assert.equal(parsed.firstTouchJson, undefined); assert.equal(parsed.pages, undefined);
  assert.ok(json.length <= 2000);
});

test('always valid JSON under the cap, even for crafted maximum-size input', () => {
  const huge = { content: 'c'.repeat(180), gclid: 'g'.repeat(250), gbraid: 'b'.repeat(250), wbraid: 'w'.repeat(250), msclkid: 'm'.repeat(250),
    gaClientId: 'x'.repeat(120), gaSessionId: 'y'.repeat(120), firstTouchId: 'z'.repeat(120), landingPage: 'l'.repeat(700), formName: 'f'.repeat(100) };
  const json = compactEventAttribution(huge);
  assert.ok(json.length <= 2000);
  assert.equal(JSON.parse(json).content, 'c'.repeat(180));
});

test('empty attribution gives an empty object, not null', () => {
  assert.equal(compactEventAttribution({}), '{}');
  assert.equal(compactEventAttribution(undefined), '{}');
});

import { stripSiteRoutePrefix } from './index.js';
test('site route prefix /_f is removed, nothing else changes', () => {
  const r = (u) => stripSiteRoutePrefix(new Request(u, { method: 'POST', body: 'x' }));
  assert.equal(new URL(r('https://dolphincentrifuge.com/_f/track/pageview?a=1').url).pathname + new URL(r('https://dolphincentrifuge.com/_f/track/pageview?a=1').url).search, '/track/pageview?a=1');
  assert.equal(new URL(r('https://dolphincentrifuge.com/_f').url).pathname, '/');
  assert.equal(new URL(r('https://dolphincentrifuge.com/_f/').url).pathname, '/');
  assert.equal(new URL(r('https://x.workers.dev/track/pageview').url).pathname, '/track/pageview');
  assert.equal(new URL(r('https://x.workers.dev/_foo').url).pathname, '/_foo');
  assert.equal(r('https://dolphincentrifuge.com/_f/x').method, 'POST');
});
