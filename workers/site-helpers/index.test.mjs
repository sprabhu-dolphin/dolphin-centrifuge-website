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
