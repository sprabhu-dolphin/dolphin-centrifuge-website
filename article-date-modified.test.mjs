// Article pages carry a real last-change date (owner decision 2026-12-04, audit point P29).
// Every page-level Article node (top-level JSON-LD or an @graph member) in the built html has a
// dateModified (YYYY-MM-DD, not in the future) and a mainEntityOfPage that resolves. Dates come from
// the page source's last git change (config/sitemap-lastmod.mjs), the same day as the sitemap lastmod.
// Nested Article nodes (cited outside works, e.g. on the press page) describe other pages and are skipped.
// Run after `npm run build`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const DIST = 'dist';
const SITE = 'https://dolphincentrifuge.com';
// Pages that truly have no git date. Each entry: page path -> reason. Empty today.
const NO_GIT_DATE = new Map([]);

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const full = path.join(dir, name);
  return statSync(full).isDirectory() ? walk(full) : name === 'index.html' ? [full] : [];
});
const typesOf = (node) => [].concat(node?.['@type'] ?? []).map(String);
const collectIds = (value, ids) => {
  if (Array.isArray(value)) value.forEach((v) => collectIds(v, ids));
  else if (value && typeof value === 'object') {
    if (typeof value['@id'] === 'string' && Object.keys(value).length > 1) ids.add(value['@id']);
    Object.values(value).forEach((v) => collectIds(v, ids));
  }
  return ids;
};

const pages = () => {
  assert.ok(existsSync(DIST), 'run npm run build first');
  return walk(DIST).map((file) => {
    const html = readFileSync(file, 'utf8');
    const blocks = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
      .map((m) => JSON.parse(m[1]));
    const top = blocks.flat(Infinity).flatMap((n) => [n, ...(Array.isArray(n?.['@graph']) ? n['@graph'] : [])]);
    const page = `/${path.relative(DIST, path.dirname(file)).split(path.sep).join('/')}/`.replace(/^\/\/$/, '/');
    return { page, canonical: SITE + page, articles: top.filter((n) => typesOf(n).includes('Article')), ids: collectIds(blocks, new Set()) };
  }).filter((p) => p.articles.length);
};

test('the built site has Article pages', () => {
  assert.ok(pages().length >= 100, 'expected about 120 Article pages');
});

test('every page-level Article has a real dateModified (YYYY-MM-DD, not in the future)', () => {
  const today = new Date().toISOString().slice(0, 10);
  const missing = [];
  for (const { page, articles } of pages()) {
    for (const article of articles) {
      if (article.dateModified === undefined) { if (!NO_GIT_DATE.has(page)) missing.push(page); continue; }
      assert.match(article.dateModified, /^\d{4}-\d{2}-\d{2}$/, `${page} dateModified ${article.dateModified}`);
      assert.ok(!Number.isNaN(Date.parse(article.dateModified)), `${page} dateModified is a real date`);
      assert.ok(article.dateModified <= today, `${page} dateModified ${article.dateModified} is in the future`);
    }
  }
  assert.deepEqual(missing, [], 'Article pages without dateModified');
});

test('every page-level Article mainEntityOfPage resolves', () => {
  for (const { page, canonical, articles, ids } of pages()) {
    for (const article of articles) {
      const meop = article.mainEntityOfPage;
      assert.ok(meop, `${page} has mainEntityOfPage`);
      if (typeof meop === 'string') {
        assert.ok(meop === canonical || ids.has(meop), `${page} mainEntityOfPage ${meop} is the page URL or a node on the page`);
      } else if (typesOf(meop).some((type) => /Page$/.test(type))) {
        assert.ok(meop['@id'] || meop.url, `${page} inline WebPage names the page`);
      } else {
        assert.ok(ids.has(meop['@id']), `${page} mainEntityOfPage ${meop['@id']} names a node on the page`);
      }
    }
  }
});
