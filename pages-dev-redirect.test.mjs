import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from './functions/_middleware.js';

const run = (url, method = 'GET') => {
  let passed = false;
  const context = { request: new Request(url, { method }), next: async () => { passed = true; return new Response('page', { status: 200 }); } };
  return onRequest(context).then((response) => ({ response, passed }));
};

test('production pages.dev redirects permanently to the same path on the real domain', async () => {
  for (const [from, to] of [
    ['https://dolphin-centrifuge-website.pages.dev/', 'https://dolphincentrifuge.com/'],
    ['https://dolphin-centrifuge-website.pages.dev/used-oil/?a=1', 'https://dolphincentrifuge.com/used-oil/?a=1'],
    ['https://dolphin-centrifuge-website.pages.dev/sitemap-index.xml', 'https://dolphincentrifuge.com/sitemap-index.xml'],
    ['https://dolphin-centrifuge-website.pages.dev/images/a/b.webp', 'https://dolphincentrifuge.com/images/a/b.webp'],
    ['https://dolphin-centrifuge-website.pages.dev/technical-data/centrifuges.v1.json', 'https://dolphincentrifuge.com/technical-data/centrifuges.v1.json'],
  ]) {
    const { response, passed } = await run(from);
    assert.equal(response.status, 301);
    assert.equal(response.headers.get('location'), to);
    assert.equal(passed, false);
  }
});

test('non-GET requests on pages.dev keep their method with 308', async () => {
  const { response } = await run('https://dolphin-centrifuge-website.pages.dev/mcp', 'POST');
  assert.equal(response.status, 308);
  assert.equal(response.headers.get('location'), 'https://dolphincentrifuge.com/mcp');
});

test('the real domain, www and preview addresses pass through untouched', async () => {
  for (const host of ['dolphincentrifuge.com', 'www.dolphincentrifuge.com', '47138a77.dolphin-centrifuge-website.pages.dev', 'my-branch.dolphin-centrifuge-website.pages.dev']) {
    const { response, passed } = await run(`https://${host}/used-oil/`);
    assert.equal(passed, true, host);
    assert.equal(response.status, 200, host);
  }
});

test('routes file sends everything except hashed assets through the function', async () => {
  const { readFileSync } = await import('node:fs');
  const routes = JSON.parse(readFileSync(new URL('./public/_routes.json', import.meta.url), 'utf8'));
  assert.deepEqual(routes.include, ['/*']);
  assert.deepEqual(routes.exclude, ['/_astro/*']);
});
