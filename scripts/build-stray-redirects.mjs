// Stray "<page>/1000" and "<page>//1000" addresses (owner go-ahead 2026-11-28) get a permanent
// redirect to the real page. Done with static _redirects rules written at build time, one set
// per page that exists in dist/, so no Pages Function runs for ordinary requests.
// Usage: node scripts/build-stray-redirects.mjs [distDir]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function pagePaths(dist) {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(dir, e.name), `${rel}${e.name}/`);
      else if (e.name === 'index.html' && rel !== '/') out.push(rel);
    }
  };
  walk(dist, '/');
  return out.sort();
}

export function strayRules(pages) {
  const rules = [];
  for (const page of pages) {
    const base = page.slice(0, -1); // "/decanter-centrifuge"
    for (const slashes of ['/', '//', '///']) {
      rules.push(`${base}${slashes}1000 ${page} 301`);
      rules.push(`${base}${slashes}1000/ ${page} 301`);
    }
  }
  return rules;
}

export function writeStrayRedirects(dist) {
  const file = path.join(dist, '_redirects');
  const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const rules = strayRules(pagePaths(dist));
  const block = ['# Stray <page>/1000 addresses (generated at build time by scripts/build-stray-redirects.mjs)', ...rules, ''].join('\n');
  fs.writeFileSync(file, `${block}\n${original}`);
  return rules.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = path.resolve(process.argv[2] || 'dist');
  const n = writeStrayRedirects(dist);
  console.log(`build-stray-redirects: wrote ${n} static rules to ${path.join(dist, '_redirects')}`);
}
