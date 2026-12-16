// Shared by the seven buyer-question pages, their FAQ structured data, llms.txt / llms-full, the
// /mcp Worker and the page WebMCP tools. All of them read src/data/buyerQuestions.mjs, so the
// words a page shows and the words an AI agent is handed are the same words.
import { buyerQuestionPages } from '../data/buyerQuestions.mjs';

export const SITE = 'https://dolphincentrifuge.com';
export const BUYER_QUESTIONS_SCHEMA = 'dolphin-buyer-questions-v1';
export const BUYER_QUESTIONS_PATH = '/technical-data/buyer-questions.v1.json';
export const BUYER_QUESTIONS_URL = `${SITE}${BUYER_QUESTIONS_PATH}`;
export const BUYER_ANSWER_TOOL = 'get_buyer_question_answer';
export const BUYER_ANSWER_OUTPUT_CAP = 4000;
export const MAX_ANSWERS = 3;

export const BUYER_ANSWER_DESCRIPTION = 'Dolphin Centrifuge\'s own answer to a plain buyer question about an industrial centrifuge: price, what comes with it, new or reconditioned, warranty, delivery, testing, support, life and maintenance, parts, power and voltage, noise, safety, installation, size and capacity, and what it can clean (used oil, diesel, coolant, hydraulic oil, biodiesel, wastewater). Pass the buyer\'s question or a topic as question (for example "how much does an industrial centrifuge cost" or "230 volts"). Returns up to three matching answers, each with its question heading, the answer sentences exactly as Dolphin published them, and the page address. Pass page alone for the list of questions on one page; pass nothing for the seven pages.';

/** Sentence-for-sentence plain text of one section: paragraphs on lines, table rows as "cell | cell". */
export function sectionText(section, separator = '\n') {
  return section.blocks.map((block) => (block.type === 'table' ? block.rows.map((row) => row.join(' | ')).join(separator) : block.text)).join(separator);
}

/** His first sentence of the page's first answer, unchanged (used as the meta description). */
export function pageDescription(page) {
  const first = page.sections[0].blocks[0].text;
  // His first sentence; when that is too short to describe the page (e.g. "Pricing is quoted per
  // application." after the 2026-12-12 no-pricing ruling), his first two sentences, still word for word.
  const sentences = first.match(/[^.!?]+[.!?]+(?=\s+[A-Z]|$)/g) || [first];
  let description = sentences[0].trim();
  if (description.length < 60 && sentences[1]) description = `${description} ${sentences[1].trim()}`;
  return description;
}

export const pageUrl = (page) => `${SITE}${page.path}`;
export const sectionAnchor = (section) => section.heading.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

/** FAQPage structured data built from the same data, same words. */
export function faqJsonLd(page) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    name: page.title,
    url: pageUrl(page),
    mainEntity: page.sections.map((section) => ({
      '@type': 'Question',
      name: section.heading,
      acceptedAnswer: { '@type': 'Answer', text: sectionText(section, ' ') },
    })),
  };
}

/** The public record the WebMCP tool fetches and the Worker builds from the same data. */
export function buildBuyerQuestionsRecord(pages = buyerQuestionPages) {
  return {
    schemaVersion: BUYER_QUESTIONS_SCHEMA,
    title: 'Dolphin Centrifuge answers to plain buyer questions about industrial centrifuges',
    note: 'The answer sentences are exactly as published on the pages named by url. Prices and times are as stated there, not guarantees; the only warranty is the mechanical warranty described in the answers.',
    pages: pages.map((page) => ({
      path: page.path,
      url: pageUrl(page),
      title: page.title,
      questions: page.sections.map((section) => ({
        question: section.heading,
        answer: sectionText(section),
        url: `${pageUrl(page)}#${sectionAnchor(section)}`,
      })),
    })),
  };
}

export const isBuyerQuestionsRecord = (data) => data?.schemaVersion === BUYER_QUESTIONS_SCHEMA && Array.isArray(data.pages)
  && data.pages.every((page) => Array.isArray(page.questions));

const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'do', 'does', 'did', 'i', 'my', 'we', 'it', 'can', 'will', 'how', 'what', 'which', 'who', 'where', 'when', 'much', 'many', 'need', 'have', 'has', 'with', 'about', 'if', 'so', 'be', 'at', 'as', 'that', 'this', 'you', 'your', 'one', 'out', 'up', 'there']);
const stem = (word) => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);
const tokens = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9$%.]+/g, ' ').split(/\s+/).map((w) => w.replace(/^[.$]+|[.]+$/g, '')).filter((w) => w && !STOP.has(w)).map(stem);
const SYNONYMS = { reconditioned: ['remanufactured', 're-manufactured', 'used'], remanufactured: ['reconditioned'], price: ['cost'], cost: ['price'], volt: ['voltage', 'phase'], voltage: ['volt'], noisy: ['loud', 'noise'], loud: ['noise'], noise: ['loud'], cheap: ['cost', 'cheaper'], lifespan: ['last', 'life'], life: ['last'], repair: ['service'], gpm: ['gallon'], flow: ['gallon', 'capacity'], size: ['capacity'] };

function score(question, queryTokens, normalizedQuery) {
  const heading = tokens(question.question);
  const body = tokens(question.answer);
  const pageTitle = tokens(question.pageTitle);
  let total = 0;
  for (const token of queryTokens) {
    const variants = [token, ...(SYNONYMS[token] ?? []).map(stem)];
    if (variants.some((v) => heading.includes(v))) total += 4;
    else if (variants.some((v) => body.includes(v))) total += 1;
    if (variants.some((v) => pageTitle.includes(v))) total += 1;
  }
  const headingNormalized = tokens(question.question).join(' ');
  if (normalizedQuery && (headingNormalized === normalizedQuery || headingNormalized.includes(normalizedQuery))) total += 20;
  return total;
}

function result(status, data, warnings = []) {
  return {
    schemaVersion: BUYER_QUESTIONS_SCHEMA,
    status,
    data,
    answerability: { canStateAsFact: status === 'ok', qualificationRequired: true, missingInputs: [] },
    warnings,
    sources: status === 'ok' ? [BUYER_QUESTIONS_URL] : [],
  };
}

/** The tool: find Dolphin's own answers. Answers are returned exactly as published. */
export function getBuyerAnswers(record, input = {}) {
  const question = typeof input.question === 'string' ? input.question.trim() : '';
  const pageFilter = typeof input.page === 'string' ? input.page.trim() : '';
  if (input.question !== undefined && typeof input.question !== 'string') return result('invalid_input', null, ['question must be text.']);
  if (input.page !== undefined && typeof input.page !== 'string') return result('invalid_input', null, ['page must be text.']);
  if (question.length > 200 || pageFilter.length > 200) return result('invalid_input', null, ['question and page are limited to 200 characters.']);

  const slug = (value) => value.toLowerCase().replace(/^https?:\/\/[^/]+/, '').replace(/^\/+|\/+$/g, '');
  let pages = record.pages;
  if (pageFilter) {
    pages = pages.filter((page) => slug(page.path) === slug(pageFilter) || slug(page.path).includes(slug(pageFilter)));
    if (!pages.length) return result('not_found', { pages: record.pages.map((page) => ({ page: page.url, title: page.title })) }, ['No page matches page; the seven pages are listed.']);
  }

  if (!question) {
    if (pageFilter) {
      const [only] = pages;
      return result('ok', { page: only.url, title: only.title, questions: only.questions.map((q) => q.question) });
    }
    return result('ok', { pages: pages.map((page) => ({ page: page.url, title: page.title, questions: page.questions.length })) });
  }

  const normalizedQuery = tokens(question).join(' ');
  const queryTokens = [...new Set(tokens(question))];
  if (!queryTokens.length) return result('invalid_input', null, ['question has no searchable words.']);
  const ranked = pages.flatMap((page) => page.questions.map((q) => ({ ...q, page: page.url, pageTitle: page.title })))
    .map((q) => ({ q, s: score(q, queryTokens, normalizedQuery) }))
    .filter((entry) => entry.s > 0)
    .sort((a, b) => b.s - a.s);
  if (!ranked.length) {
    return result('no_match', { pages: record.pages.map((page) => ({ page: page.url, title: page.title })) }, ['No published answer matches; the seven pages are listed. Do not infer an answer; ask Dolphin on (248) 522-2573.']);
  }
  const top = ranked.slice(0, MAX_ANSWERS);
  return result('ok', {
    answers: top.map(({ q }) => ({ question: q.question, answer: q.answer, page: q.page, pageTitle: q.pageTitle, url: q.url })),
    matches: ranked.length,
  }, ranked.length > MAX_ANSWERS ? [`Showing ${MAX_ANSWERS} of ${ranked.length} matching answers; narrow the question or pass page.`] : []);
}
