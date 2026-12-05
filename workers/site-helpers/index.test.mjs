import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { pick } from './index.js';

test('exactly the five route patterns are handled; anything else is not', () => {
  for (const p of ['/central/api/session', '/central/api/x/y', '/central/agent/ping', '/mcp', '/mcp/x', '/api/ads-attribution']) assert.ok(pick(p), p);
  for (const p of ['/', '/central/', '/centralx/api/a', '/mcpx', '/api/ads-attribution/x', '/api/other', '/central/apix']) assert.equal(pick(p), null, p);
});

test('a helper answer carries the marker header and the handler gets the Pages context shape', async () => {
  const env = { MCP: { fetch: async (r) => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }) } };
  const res = await worker.fetch(new Request('https://dolphincentrifuge.com/mcp', { headers: { accept: 'application/json', 'cf-connecting-ip': '203.0.113.9' } }), env, { waitUntil() {} });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-dolphin-helper'), 'worker');
  assert.equal(await res.text(), '{"ok":true}');
});

test('with no MCP binding the answer is the handler\'s own 503 JSON', async () => {
  const res = await worker.fetch(new Request('https://dolphincentrifuge.com/mcp'), {}, { waitUntil() {} });
  assert.equal(res.status, 503);
});

// Round 5 follow-up (2026-12-05): a query string never changes who answers. Route patterns without a trailing wildcard do
// not match "/mcp?x=1", so the zone routes are /mcp* and /api/ads-attribution* (see wrangler.toml); the Worker picks by path only.
test('a helper path with a query string is handled by the same handler; other paths that merely start alike are passed on', async () => {
  const env = { MCP: { fetch: async () => new Response('{"ok":true}') } };
  for (const u of ['/mcp?x=1', '/mcp/?x=1', '/mcp/x?y=2']) {
    const res = await worker.fetch(new Request('https://dolphincentrifuge.com' + u), env, { waitUntil() {} });
    assert.equal(res.headers.get('x-dolphin-helper'), 'worker', u);
  }
  const ads = await worker.fetch(new Request('https://dolphincentrifuge.com/api/ads-attribution?x=1', { method: 'POST', headers: { origin: 'https://dolphincentrifuge.com' }, body: '{}' }), env, { waitUntil() {} });
  assert.equal(ads.status, 400);assert.equal(ads.headers.get('x-dolphin-helper'), 'worker');
  const realFetch = globalThis.fetch, passed = [];
  globalThis.fetch = async (r) => { passed.push(new URL(r.url).pathname + new URL(r.url).search); return new Response('site', { status: 404 }); };
  try {
    for (const u of ['/mcpfoo?x=1', '/mcp-foo/', '/api/ads-attributionfoo', '/api/ads-attribution/x']) {
      const res = await worker.fetch(new Request('https://dolphincentrifuge.com' + u), env, { waitUntil() {} });
      assert.equal(res.headers.get('x-dolphin-helper'), null, u);assert.equal(res.status, 404, u);
    }
  } finally { globalThis.fetch = realFetch; }
  assert.deepEqual(passed, ['/mcpfoo?x=1', '/mcp-foo/', '/api/ads-attributionfoo', '/api/ads-attribution/x']);
});

// Live check on the real domain (needs the network): fails if the zone routes do not cover the query-string forms.
// Run with: LIVE_DOOR_TEST=1 node --test workers/site-helpers/index.test.mjs
test('LIVE: helper paths with a query string are answered by the Worker on dolphincentrifuge.com', { skip: !process.env.LIVE_DOOR_TEST }, async () => {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
  const call = (path, init = {}) => fetch('https://dolphincentrifuge.com' + path, { redirect: 'manual', ...init, headers: { 'user-agent': UA, ...(init.headers || {}) } });
  for (const p of ['/mcp', '/mcp?x=1', '/mcp/?x=1', '/central/api/session?x=1']) assert.equal((await call(p, { headers: { accept: 'application/json' } })).headers.get('x-dolphin-helper'), 'worker', p);
  const ads = await call('/api/ads-attribution?x=1', { method: 'POST', headers: { origin: 'https://dolphincentrifuge.com', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(ads.headers.get('x-dolphin-helper'), 'worker', '/api/ads-attribution?x=1');assert.equal(ads.status, 400);
  for (const p of ['/mcpfoo', '/mcp-foo/']) { const r = await call(p); assert.equal(r.headers.get('x-dolphin-helper'), null, p);assert.equal(r.status, 404, p); }
});
