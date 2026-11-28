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

test('stray /1000 and //1000 addresses redirect to the real page when it exists, otherwise fall through', async () => {
  const pages = new Set(['/decanter-centrifuge/', '/tour/x/']);
  const env = { ASSETS: { fetch: async (request) => new Response(null, { status: pages.has(new URL(request.url).pathname) ? 200 : 404 }) } };
  const go = async (url, method = 'GET') => {
    let passed = false;
    const response = await onRequest({ request: new Request(url, { method }), env, next: async () => { passed = true; return new Response('x', { status: 404 }); } });
    return { response, passed };
  };
  for (const path of ['/decanter-centrifuge/1000', '/decanter-centrifuge//1000', '/decanter-centrifuge/1000/', '/decanter-centrifuge///1000']) {
    const { response, passed } = await go(`https://dolphincentrifuge.com${path}`);
    assert.equal(response.status, 301, path);
    assert.equal(response.headers.get('location'), 'https://dolphincentrifuge.com/decanter-centrifuge/', path);
    assert.equal(passed, false);
  }
  const nested = await go('https://dolphincentrifuge.com/tour/x//1000');
  assert.equal(nested.response.headers.get('location'), 'https://dolphincentrifuge.com/tour/x/');
  for (const path of ['/no-such-page/1000', '/1000', '/decanter-centrifuge/10000', '/images/a-1000.webp']) {
    const { response, passed } = await go(`https://dolphincentrifuge.com${path}`);
    assert.equal(passed, true, path);
    assert.equal(response.status, 404, path);
  }
  const post = await go('https://dolphincentrifuge.com/decanter-centrifuge/1000', 'POST');
  assert.equal(post.passed, true);
});
