// Cloudflare Pages reads _redirects top to bottom and, once it meets the first rule with a
// wildcard or :placeholder, counts EVERY later rule as dynamic, with a hard limit of 100.
// Lines past that limit are silently skipped (live: the last 15 rules of public/_redirects
// returned 404). This build step writes dist/_redirects with every static rule first and the
// dynamic rules after, keeping each group's own order, so only real wildcard rules count as dynamic.
// Usage: node scripts/order-redirects.mjs [distDir]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_STATIC = 2000;
export const MAX_DYNAMIC = 100;
const isDynamic = (from) => /\*/.test(from) || /:[A-Za-z]\w*/.test(from);

export function orderRedirects(text) {
  const statics = [];
  const dynamics = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    (isDynamic(line.split(/\s+/)[0]) ? dynamics : statics).push(line);
  }
  // An old address listed only with its final slash returned 404 without it: add the no-slash twin.
  const known = new Set(statics.map((line) => line.split(/\s+/)[0]));
  for (const line of [...statics]) {
    const [from, ...rest] = line.split(/\s+/);
    const bare = from.replace(/\/$/, '');
    if (from === bare || !bare || known.has(bare) || rest[0] === from) continue;
    known.add(bare);
    statics.push([bare, ...rest].join(' '));
  }
  if (statics.length > MAX_STATIC) throw new Error(`_redirects: ${statics.length} static rules, limit ${MAX_STATIC}`);
  if (dynamics.length > MAX_DYNAMIC) throw new Error(`_redirects: ${dynamics.length} dynamic rules, limit ${MAX_DYNAMIC}`);
  const out = ['# Static rules (no wildcard or placeholder), first, so they never count against the 100 dynamic-rule limit', ...statics, '', '# Dynamic rules (wildcards and placeholders)', ...dynamics, ''];
  return { text: out.join('\n'), staticCount: statics.length, dynamicCount: dynamics.length };
}

export function writeOrderedRedirects(dist) {
  const file = path.join(dist, '_redirects');
  const result = orderRedirects(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, result.text);
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = path.resolve(process.argv[2] || 'dist');
  const r = writeOrderedRedirects(dist);
  console.log(`order-redirects: ${r.staticCount} static, ${r.dynamicCount} dynamic rules in ${path.join(dist, '_redirects')}`);
}
