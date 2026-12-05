import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { onRequest } from './workers/site-helpers/handlers/mcp/[[path]].js';
import { clientHash, clientKey } from './workers/dolphin-mcp/src/clientKey.js';

const proxySource = readFileSync(new URL('./workers/site-helpers/handlers/mcp/[[path]].js', import.meta.url), 'utf8');
const toml = readFileSync(new URL('./workers/dolphin-mcp/wrangler.toml', import.meta.url), 'utf8');

function bindingSpy() {
  const seen = [];
  return { seen, MCP: { fetch: async (req) => { seen.push(req); return new Response('{"ok":true}', { status: 200 }); } } };
}

test('the trust in x-dolphin-client-ip rests on the Worker having no public address', () => {
  assert.match(toml, /^workers_dev\s*=\s*false/m);
  assert.doesNotMatch(proxySource, /workers\.dev/);
  assert.doesNotMatch(proxySource, /await fetch\(/);
});

test('proxy: x-dolphin-client-ip comes only from cf-connecting-ip, never copied from the caller', async () => {
  const { seen, MCP } = bindingSpy();
  const req = new Request('https://dolphincentrifuge.com/mcp', {
    method: 'POST', body: '{}',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7', 'x-dolphin-client-ip': '198.51.100.1' },
  });
  const res = await onRequest({ request: req, env: { MCP } });
  assert.equal(res.status, 200);
  assert.equal(seen[0].headers.get('x-dolphin-client-ip'), '203.0.113.7');

  const forged = new Request('https://dolphincentrifuge.com/mcp', { method: 'GET', headers: { 'x-dolphin-client-ip': '198.51.100.1' } });
  await onRequest({ request: forged, env: { MCP } });
  assert.equal(seen[1].headers.get('x-dolphin-client-ip'), null);
});

test('proxy: no binding answers 503 at once and never fetches a public address', async () => {
  const realFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return new Response(''); };
  try {
    for (const env of [{}, { MCP: {} }, { MCP: { fetch: 'nope' } }, undefined]) {
      const res = await onRequest({ request: new Request('https://dolphincentrifuge.com/mcp'), env });
      assert.equal(res.status, 503);
    }
  } finally { globalThis.fetch = realFetch; }
  assert.equal(called, false);
});

const reqWith = (h) => new Request('https://dolphin-mcp/mcp', { headers: h });

test('worker key: well-formed x-dolphin-client-ip, else CF-Connecting-IP, else unknown', () => {
  assert.equal(clientKey(reqWith({ 'x-dolphin-client-ip': '203.0.113.7', 'cf-connecting-ip': '10.0.0.1' })), '203.0.113.7');
  assert.equal(clientKey(reqWith({ 'x-dolphin-client-ip': '2001:db8::1' })), '2001:db8::1');
  assert.equal(clientKey(reqWith({ 'x-dolphin-client-ip': 'not an ip', 'cf-connecting-ip': '10.0.0.1' })), '10.0.0.1');
  assert.equal(clientKey(reqWith({ 'x-dolphin-client-ip': '1'.repeat(46) })), 'unknown');
  assert.equal(clientKey(reqWith({ 'x-dolphin-client-ip': 'a:b:c:d:e:f:'.repeat(5) })), 'unknown');
  assert.equal(clientKey(reqWith({})), 'unknown');
});

test('worker hash: 16 hex characters, stable, and unknown stays unknown', async () => {
  const h = await clientHash('203.0.113.7');
  assert.match(h, /^[0-9a-f]{16}$/);
  assert.equal(await clientHash('203.0.113.7'), h);
  assert.notEqual(await clientHash('203.0.113.8'), h);
  assert.equal(await clientHash('unknown'), 'unknown');
});

test('proxy: sets x-dolphin-via itself; the MCP Worker answers 404 without it and answers normally with it', async () => {
  const { seen, MCP } = bindingSpy();
  await onRequest({ request: new Request('https://dolphincentrifuge.com/mcp', { headers: { 'x-dolphin-via': 'forged' } }), env: { MCP } });
  assert.equal(seen[0].headers.get('x-dolphin-via'), 'site-helpers');
  const { default: worker } = await import('./workers/dolphin-mcp/src/index.js');
  const bare = await worker.fetch(new Request('https://dolphin-mcp/mcp', { headers: { accept: 'application/json' } }), {});
  assert.equal(bare.status, 404);
  const via = await worker.fetch(new Request('https://dolphin-mcp/mcp', { headers: { accept: 'application/json', 'x-dolphin-via': 'site-helpers' } }), {});
  assert.equal(via.status, 200);
});
