import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const worker = readFileSync(new URL('./workers/dolphin-mcp/src/index.js', import.meta.url), 'utf8');
const proxy = readFileSync(new URL('./functions/mcp/[[path]].js', import.meta.url), 'utf8');

test('MCP quote limiter keys on the connecting address only, never on a caller-supplied header', () => {
  const line = worker.split('\n').find((l) => l.startsWith('const clientIp'));
  assert.equal(line, "const clientIp = (request) => request.headers.get('CF-Connecting-IP') || '';");
  assert.equal(/x-dolphin-client-ip/i.test(worker.replace(/\/\/.*$/gm, '')), false);
  assert.equal(/x-dolphin-client-ip/i.test(proxy), false);
});

test('the /mcp proxy uses a service binding when the Pages project has one, the public address otherwise', () => {
  assert.match(proxy, /context\.env\.MCP\.fetch\(upstream\)/);
  assert.match(proxy, /: await fetch\(upstream\)/);
});
