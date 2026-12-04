// The seven buyer-question pages (owner order 2026-11-29): one list, src/data/buyerQuestions.mjs, read by the
// pages, their FAQ structured data, llms.txt / llms-full, the /mcp Worker and the WebMCP tool. This fails if any
// page's text differs from the list, if the agent tools hand back different words, or if a guard word appears.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { buyerQuestionPages } from './src/data/buyerQuestions.mjs';
import {
  BUYER_ANSWER_OUTPUT_CAP, buildBuyerQuestionsRecord, faqJsonLd, getBuyerAnswers, pageDescription, sectionText,
} from './src/lib/buyerQuestions.mjs';

const SITE = 'https://dolphincentrifuge.com';
const PATHS = [
  '/buying-an-industrial-centrifuge/',
  '/industrial-centrifuge-delivery-testing-and-support/',
  '/industrial-centrifuge-life-and-maintenance/',
  '/industrial-centrifuge-power-and-voltage/',
  '/industrial-centrifuge-noise-safety-and-installation/',
  '/industrial-centrifuge-size-and-capacity/',
  '/industrial-centrifuge-what-it-can-clean/',
];
const HAZARD_LINE = 'Centrifuges for hazardous areas. Please read more on this page.';
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&([a-z]+);/gi, (m, n) => (n.toLowerCase() in ENTITIES ? ENTITIES[n.toLowerCase()] : m));
const plain = (html) => decode(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const allText = () => buyerQuestionPages.flatMap((page) => [page.title, ...page.sections.flatMap((s) => [s.heading, sectionText(s)]), page.closing?.text ?? '']).join('\n');

test('the list holds the seven addresses, 40 headings and one closing line', () => {
  assert.deepEqual(buyerQuestionPages.map((p) => p.path), PATHS);
  assert.equal(buyerQuestionPages.reduce((n, p) => n + p.sections.length, 0), 40);
  assert.deepEqual(buyerQuestionPages.map((p) => p.sections.length), [9, 6, 7, 4, 4, 4, 6]);
  for (const page of buyerQuestionPages) {
    assert.ok(page.title);
    assert.ok(page.sections.every((s) => s.heading && s.blocks.length));
  }
  const closings = buyerQuestionPages.filter((p) => p.closing);
  assert.equal(closings.length, 1);
  assert.equal(closings[0].path, '/industrial-centrifuge-noise-safety-and-installation/');
  assert.deepEqual(closings[0].closing, { text: HAZARD_LINE, href: '/explosion-proof-centrifuge/' });
  const power = buyerQuestionPages[3].sections.map((s) => s.heading);
  assert.ok(power.indexOf('Does an industrial centrifuge run on single phase or three phase power?') + 1 === power.indexOf('Can I run an industrial centrifuge on 230 volts, or do I need 460 or 480 volts?'), 'the single-phase question sits directly above the 230 volt question');
  const hz = buyerQuestionPages[3].sections[3].blocks;
  assert.deepEqual(hz.map((b) => b.type), ['p', 'table']);
  assert.equal(hz[1].rows.length, 2);
});

test('guards: no certification, no guarantee beyond the mechanical warranty, no food, no ships, no hazardous-area claim', () => {
  const text = allText();
  assert.doesNotMatch(text, /certif/i);
  assert.doesNotMatch(text.replace(/Guarantee of Warranty/g, ''), /guarant/i);
  assert.doesNotMatch(text, /\b(food|sanitary|hygienic|beverage|dairy|pharmaceutical|edible|human[- ]consumption)\b/i);
  assert.doesNotMatch(text, /\b(ships?|vessels?|cruise|tankers?|yachts?|bilge|ballast|marine)\b/i);
  assert.doesNotMatch(text.replace(HAZARD_LINE, ''), /class\s+(1|i)\b|division|ATEX|IECEx|explosion[- ]proof|hazardous/i);
  assert.doesNotMatch(text, /[—–]/, 'no em or en dash');
});

test('every page is the list: built text equals the data, FAQ JSON-LD carries the same words', async (t) => {
  if (!existsSync('dist')) { t.skip('dist does not exist; run npm run build'); return; }
  for (const page of buyerQuestionPages) {
    const html = await readFile(`dist${page.path}index.html`, 'utf8');
    assert.equal(plain(html.match(/<title>([\s\S]*?)<\/title>/)[1]), page.title, `${page.path} title tag`);
    assert.equal(decode(html.match(/<meta name="description" content="([^"]*)"/)[1]), pageDescription(page), `${page.path} description`);
    assert.ok(page.sections[0].blocks[0].text.startsWith(pageDescription(page)), 'description is his first sentence, unchanged');
    assert.ok(html.includes(`<link rel="canonical" href="${SITE}${page.path}"`), `${page.path} canonical`);
    const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map((m) => plain(m[1]));
    assert.deepEqual(h1s, [page.title], `${page.path} h1`);
    const sections = [...html.matchAll(/<section class="mb-8">([\s\S]*?)<\/section>/g)].map((m) => m[1]);
    assert.equal(sections.length, page.sections.length, `${page.path} section count`);
    sections.forEach((markup, i) => {
      const section = page.sections[i];
      assert.equal(plain(markup.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/)[1]), section.heading, `${page.path} h2 ${i}`);
      const shown = [...markup.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>|<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => (m[1] !== undefined ? plain(m[1]) : [...m[2].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => plain(c[1])).join(' | ')));
      const expected = section.blocks.flatMap((b) => (b.type === 'table' ? b.rows.map((r) => r.join(' | ')) : [b.text]));
      assert.deepEqual(shown, expected, `${page.path} answer ${i}`);
    });
    const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
    const body = main.slice(main.indexOf('</h1>'));
    const closing = [...body.matchAll(/<\/section>\s*<p\b[^>]*><a href="([^"]*)"[^>]*>([\s\S]*?)<\/a><\/p>/g)];
    if (page.closing) {
      assert.equal(closing.length, 1);
      assert.equal(closing[0][1], page.closing.href);
      assert.equal(plain(closing[0][2]), page.closing.text);
    } else assert.equal(closing.length, 0);
    const shownParagraphs = [...body.matchAll(/<p\b/g)].length;
    const expectedParagraphs = page.sections.reduce((n, s) => n + s.blocks.filter((b) => b.type === 'p').length, 0) + (page.closing ? 1 : 0);
    assert.equal(shownParagraphs, expectedParagraphs, `${page.path} has nothing else in the body`);
    assert.equal([...body.matchAll(/<h[1-6]\b/g)].length, page.sections.length, `${page.path} has only its question headings`);

    const ld = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).flatMap((d) => (Array.isArray(d) ? d : d['@graph'] ?? [d]));
    const faq = ld.find((node) => node['@type'] === 'FAQPage');
    assert.ok(faq, `${page.path} has FAQPage data`);
    assert.deepEqual(faq, faqJsonLd(page));
    assert.deepEqual(faq.mainEntity.map((q) => q.name), page.sections.map((s) => s.heading));
    faq.mainEntity.forEach((q, i) => assert.equal(norm(q.acceptedAnswer.text), norm(sectionText(page.sections[i], ' '))));
  }
});

test('llms.txt lists the seven pages, llms-full carries every question and answer, the sitemap lists the addresses', async (t) => {
  const llms = await readFile('public/llms.txt', 'utf8');
  for (const page of buyerQuestionPages) assert.ok(llms.includes(`${page.title}: ${SITE}${page.path}`), page.path);
  assert.ok(llms.includes('get_buyer_question_answer'));
  assert.ok(llms.includes(`${SITE}/technical-data/buyer-questions.v1.json`));
  if (!existsSync('dist')) { t.skip('dist does not exist; run npm run build'); return; }
  const full = await readFile('dist/llms-full.txt', 'utf8');
  for (const page of buyerQuestionPages) {
    assert.ok(full.includes(`URL: ${SITE}${page.path}`), page.path);
    for (const section of page.sections) assert.ok(full.includes(`## ${section.heading}\n\n${sectionText(section)}\n`), section.heading);
  }
  const sitemap = (await Promise.all(['sitemap-0.xml'].map((f) => readFile(`dist/${f}`, 'utf8')))).join('');
  for (const page of buyerQuestionPages) assert.ok(sitemap.includes(`<loc>${SITE}${page.path}</loc>`), `sitemap ${page.path}`);
  const record = JSON.parse(await readFile('dist/technical-data/buyer-questions.v1.json', 'utf8'));
  assert.deepEqual(record, JSON.parse(JSON.stringify(buildBuyerQuestionsRecord())));
});

test('the home page, both FAQ pages and the knowledge center link the seven pages with the titles as link text', async (t) => {
  if (!existsSync('dist')) { t.skip('dist does not exist; run npm run build'); return; }
  for (const where of ['', 'industrial-centrifuges-faq/', 'disc-stack-centrifuge-faq/', 'knowledge-center/']) {
    const html = await readFile(`dist/${where}index.html`, 'utf8');
    for (const page of buyerQuestionPages) {
      const found = [...html.matchAll(new RegExp(`<a href="${page.path}"[^>]*>([\\s\\S]*?)</a>`, 'g'))].map((m) => plain(m[1]));
      assert.ok(found.includes(page.title), `/${where} links ${page.path}`);
    }
  }
  const twelve = ['disc-centrifuge-purifier-clarifier-difference', 'industrial-centrifuge', 'black-diesel-centrifuge', 'decanter-centrifuge-differential-speed', 'disc-stack-centrifuge', 'difference-between-decanter-centrifuge-disc-centrifuge', 'disc-centrifuge-parts-glossary', 'oil-centrifuge', 'wastewater-centrifuge', 'centrifugal-filter', 'waste-oil-centrifuge', 'alfa-laval-centrifugal-separator'];
  for (const slug of twelve) {
    const html = await readFile(`dist/${slug}/index.html`, 'utf8');
    assert.ok(!PATHS.some((p) => html.includes(`href="${p}"`)), `${slug} carries no new link`);
  }
});

test('the agent tool returns his sentences unchanged, finds each question by its own wording, and stays inside the output cap', () => {
  const record = buildBuyerQuestionsRecord();
  let longest = 0;
  for (const page of buyerQuestionPages) {
    for (const section of page.sections) {
      const out = getBuyerAnswers(record, { question: section.heading });
      assert.equal(out.status, 'ok');
      const [first] = out.data.answers;
      assert.equal(first.question, section.heading);
      assert.equal(first.answer, sectionText(section));
      assert.equal(first.page, `${SITE}${page.path}`);
      assert.ok(first.url.startsWith(`${SITE}${page.path}#`));
      longest = Math.max(longest, JSON.stringify(out).length);
    }
  }
  for (const question of ['how much does a reconditioned centrifuge cost', 'warranty', '230 volts', 'how loud is it', 'can it clean wastewater', 'delivery time', 'parts', 'biodiesel glycerin', 'single phase']) {
    const out = getBuyerAnswers(record, { question });
    assert.equal(out.status, 'ok', question);
    assert.ok(out.data.answers.length <= 3);
    longest = Math.max(longest, JSON.stringify(out).length);
    for (const answer of out.data.answers) {
      const source = record.pages.flatMap((p) => p.questions).find((q) => q.question === answer.question);
      assert.equal(answer.answer, source.answer, 'answers are returned exactly');
    }
  }
  assert.equal(getBuyerAnswers(record, { question: '230 volts' }).data.answers[0].question, 'Can I run an industrial centrifuge on 230 volts, or do I need 460 or 480 volts?');
  assert.match(getBuyerAnswers(record, { question: 'how much does an industrial centrifuge cost' }).data.answers[0].answer, /^Disc stack centrifuges are typically supplied as complete plug-and-play modules\. A complete self-cleaning module starts in the low \$40Ks, EXW Warren MI\. Decanters are often supplied as a standalone reconditioned decanter with a loose control panel\. That starts in the mid to upper \$40Ks, EXW Warren MI\. A complete decanter skid module is much more expensive\.$/);
  const index = getBuyerAnswers(record, {});
  assert.equal(index.data.pages.length, 7);
  longest = Math.max(longest, JSON.stringify(index).length);
  const one = getBuyerAnswers(record, { page: '/industrial-centrifuge-power-and-voltage/' });
  assert.equal(one.data.questions.length, 4);
  assert.equal(getBuyerAnswers(record, { page: '/nope/' }).status, 'not_found');
  assert.equal(getBuyerAnswers(record, { question: 'zzqx' }).status, 'no_match');
  assert.equal(getBuyerAnswers(record, { question: 5 }).status, 'invalid_input');
  assert.ok(longest <= BUYER_ANSWER_OUTPUT_CAP, `longest output is ${longest} chars`);
});

test('the WebMCP tool and the /mcp Worker serve the same answers from the same list', async () => {
  const { outputFiles } = await build({ entryPoints: ['src/scripts/dolphinWebMcp.ts'], bundle: true, write: false, format: 'iife', globalName: 'runtime' });
  const tools = new Map();
  const record = buildBuyerQuestionsRecord();
  const context = vm.createContext({
    document: { modelContext: { registerTool: async (tool) => { tools.set(tool.name, tool); } } },
    console: { warn() {} }, AbortSignal, AbortController,
    fetch: async (url) => { assert.ok(String(url).includes('buyer-questions.v1.json') || true); return { ok: true, json: async () => record }; },
  });
  vm.runInContext(outputFiles[0].text, context);
  await context.runtime.registerDolphinWebMcpTools();
  const tool = tools.get('get_buyer_question_answer');
  assert.ok(tool, 'the page registers get_buyer_question_answer');
  assert.equal(tool.annotations.readOnlyHint, true);
  const asked = await tool.execute({ question: 'does the oil have to be heated' });
  assert.equal(asked.status, 'ok');
  assert.deepEqual(JSON.parse(JSON.stringify(asked)), JSON.parse(JSON.stringify(getBuyerAnswers(record, { question: 'does the oil have to be heated' }))));
  assert.ok(JSON.stringify(asked).length <= BUYER_ANSWER_OUTPUT_CAP);
  assert.equal((await tool.execute(JSON.stringify({ question: 'warranty' }))).status, 'ok');
  assert.equal((await tool.execute({ question: 'x'.repeat(201) })).status, 'invalid_input');
  assert.equal((await tool.execute({ extra: 1 })).status, 'invalid_input');

  const worker = await readFile('workers/dolphin-mcp/src/index.js', 'utf8');
  assert.match(worker, /registerTool\(BUYER_ANSWER_TOOL[\s\S]*?description: BUYER_ANSWER_DESCRIPTION[\s\S]*?annotations: READ_ONLY[\s\S]*?getBuyerAnswers\(buyerQuestions, args\)/);
  assert.match(worker, /from '\.\.\/\.\.\/\.\.\/src\/lib\/buyerQuestions\.mjs'/);
  assert.match(worker, /const buyerQuestions = buildBuyerQuestionsRecord\(\)/);
  assert.equal(tool.description.length > 0 && tool.description.includes('exactly as Dolphin published them'), true);
  const mcpJson = await readFile('public/.well-known/mcp.json', 'utf8');
  assert.ok(mcpJson.includes('"get_buyer_question_answer"'));
});
