#!/usr/bin/env node
/**
 * Postbuild, runs after build-llms-full.mjs: appends the seven buyer-question pages to dist/llms-full.txt,
 * every question with its answer sentences exactly as in src/data/buyerQuestions.mjs (the one list the pages,
 * the /mcp server and the WebMCP tools read too). Kept apart from build-llms-full.mjs on purpose.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buyerQuestionPages } from '../src/data/buyerQuestions.mjs';
import { pageDescription, pageUrl, sectionText } from '../src/lib/buyerQuestions.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'dist', 'llms-full.txt');
const MAX_BYTES = 400 * 1024;
const MARKER = '\n# BUYER QUESTIONS\n';

if (!fs.existsSync(file)) {
  console.error('build-llms-full-buyer-questions: dist/llms-full.txt is missing; run build-llms-full.mjs first');
  process.exit(1);
}
const existing = fs.readFileSync(file, 'utf8');
if (existing.includes(MARKER)) {
  console.log('build-llms-full-buyer-questions: already appended');
  process.exit(0);
}
const parts = buyerQuestionPages.map((page) => [
  '---',
  `# ${page.title}`,
  `URL: ${pageUrl(page)}`,
  `Description: ${pageDescription(page)}`,
  '',
  ...page.sections.flatMap((section) => [`## ${section.heading}`, '', sectionText(section), '']),
  ...(page.closing ? [page.closing.text, ''] : []),
].join('\n').trimEnd());
const out = `${existing.trimEnd()}\n${MARKER}\n${parts.join('\n\n')}\n`;
const bytes = Buffer.byteLength(out, 'utf8');
if (bytes > MAX_BYTES) {
  console.error(`build-llms-full-buyer-questions: output ${bytes} bytes exceeds ${MAX_BYTES}`);
  process.exit(1);
}
fs.writeFileSync(file, out);
console.log(`build-llms-full-buyer-questions: appended ${buyerQuestionPages.length} pages to dist/llms-full.txt (${bytes} bytes)`);
