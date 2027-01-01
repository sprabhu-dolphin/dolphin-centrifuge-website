// Every top-level JSON-LD block in the built site must be readable by search engines: valid JSON, with @context,
// and never an array spread into an object (which leaves a "0" key).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const files = fs.readdirSync('dist', { recursive: true }).filter((f) => String(f).endsWith('.html'));

test('JSON-LD blocks parse, carry @context and keep their shape', () => {
  assert.ok(files.length > 100, 'run the build first');
  for (const file of files) {
    const html = fs.readFileSync(path.join('dist', String(file)), 'utf8');
    for (const [, body] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
      const data = JSON.parse(body);
      for (const block of Array.isArray(data) ? data : [data]) {
        assert.ok(block['@context'], `${file}: block without @context`);
        assert.ok(!('0' in block), `${file}: array spread into an object`);
      }
    }
  }
});
