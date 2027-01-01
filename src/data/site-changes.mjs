// Ship log for the admin dashboard's Search & AI view: every change that could move Google or AI visibility,
// on the date it went live. The dashboard draws each one as a marker on the Search Console trend and offers
// a before/after comparison around it, so a ranking move can be lined up with what caused it.
//
// ADD A LINE WHENEVER SOMETHING SHIPS (a merged PR, a Cloudflare rule, a Google Business Profile or listing edit).
// date: the day it went live (YYYY-MM-DD, US Eastern). label: short and plain. kind: one of
//   'content' (new or rewritten page text), 'seo' (titles, descriptions, schema, links, redirects),
//   'tech' (speed, images, crawling, agent/AI discovery), 'offsite' (Google profile, listings, Bing),
//   'tracking' (a change to how the numbers themselves are measured).
// pages: site paths the change touched most directly (optional; [] means site-wide).
// ref: PR number or commit, so the change can be found again.
export const SITE_CHANGES = [
  { date: '2026-12-04', kind: 'tracking', label: 'Forms and page-view beacons moved to the site\'s own domain (/_f)', pages: [], ref: '9d11d02' },
  { date: '2026-12-11', kind: 'seo', label: 'Cloudflare 301s for old WordPress ?p= links', pages: [], ref: 'Cloudflare rule' },
  { date: '2026-12-11', kind: 'seo', label: 'Industrial Centrifuges added to the Products menu (site-wide link)', pages: ['/industrial-centrifuge/'], ref: '21eab6d' },
  { date: '2026-12-11', kind: 'seo', label: 'Schema names match titles on disc stack and waste oil pages', pages: ['/disc-stack-centrifuge/', '/waste-oil-centrifuge/'], ref: '15ee278' },
  { date: '2026-12-11', kind: 'seo', label: 'Model names linked to machine pages on repair pages', pages: ['/alfa-laval-centrifugal-separator/', '/centrifugal-filter/', '/disc-centrifuge-parts-glossary/', '/disc-centrifuge-purifier-clarifier-difference/'], ref: '50afec5' },
  { date: '2026-12-12', kind: 'tech', label: 'Lighter images (lossless) plus width/height on every image', pages: [], ref: 'PR 101' },
  { date: '2026-12-12', kind: 'seo', label: 'Trimmed meta descriptions Google was cutting off (15 pages)', pages: [], ref: 'PR 102' },
  { date: '2026-12-12', kind: 'seo', label: '301s for the last old WordPress pages that still 404', pages: [], ref: 'PR 104' },
  { date: '2026-12-12', kind: 'tech', label: 'Agent discovery: Content Signals, API catalog, Link headers', pages: [], ref: 'PR 105' },
  { date: '2026-12-12', kind: 'content', label: '3D model renders as mid-page banners, new WHPX 405 hero', pages: ['/alfa-laval-whpx-405/', '/alfa-laval-whpx-513/', '/alfa-laval-mopx-207-centrifuge/', '/alfa-laval-mab-103-centrifuge/', '/epc-industrial-centrifuge-systems/'], ref: 'PR 106' },
  { date: '2026-12-12', kind: 'seo', label: 'Repair Service schema gets @id and url', pages: ['/industrial-disc-centrifuge-repair/'], ref: 'PR 107' },
  { date: '2026-12-13', kind: 'content', label: 'Founding line: since 1982, Michigan corporation since 2002', pages: [], ref: 'PR 110' },
  { date: '2026-12-13', kind: 'content', label: 'New post: buying a used Alfa Laval on eBay or at auction', pages: ['/buying-used-alfa-laval-centrifuge-ebay-auction/'], ref: 'PR 111' },
  { date: '2026-12-14', kind: 'seo', label: 'Internal links to and from the eBay/auction post (2 to 9)', pages: ['/buying-used-alfa-laval-centrifuge-ebay-auction/', '/used-alfa-laval-centrifuges-for-sale/'], ref: 'PR 112' },
  { date: '2026-12-17', kind: 'seo', label: 'FAQ schema on the eBay/auction post (7 questions, owner answers word for word)', pages: ['/buying-used-alfa-laval-centrifuge-ebay-auction/'], ref: 'PR 121' },
  { date: '2026-12-17', kind: 'seo', label: 'Meta description "Yes." now includes the owner\'s second sentence', pages: ['/industrial-centrifuge-what-it-can-clean/'], ref: 'PR 113' },
  { date: '2026-12-17', kind: 'seo', label: 'Parts page: spare parts supply Service schema (page text word for word)', pages: ['/alfa-laval-centrifuge-parts/'], ref: 'PR 122' },
  { date: '2026-12-17', kind: 'seo', label: 'FAQ schema (page text word for word) on 6 knowledge pages', pages: ['/disc-centrifuge-friction-clutch/', '/waste-oil-emulsion-centrifuge/', '/disc-stack-centrifuge-operating-water/', '/centrifuge-rcf-rpm-difference-calculation/', '/disc-stack-centrifuge-sludge-ejection-cycle-time/', '/disc-stack-centrifuge-remove-metals-ash-used-oil/'], ref: 'PR 123' },
  { date: '2026-12-17', kind: 'seo', label: 'Related links to Used vs Remanufactured (buyer checklist) from 5 main pages (8 to 13)', pages: ['/used-vs-remanufactured-alfa-laval-centrifuge/', '/industrial-centrifuge/', '/decanter-centrifuge/', '/waste-oil-centrifuge/', '/industrial-disc-centrifuge-repair/', '/alfa-laval-centrifuges/'], ref: 'PR 124' },
  { date: '2026-12-17', kind: 'seo', label: 'FAQ schema (page text word for word) on 5 more knowledge pages', pages: ['/wvo-centrifuge-separator/', '/disc-stack-centrifuge-liquid-seal-break/', '/disc-centrifuge-cannot-reach-operating-speed/', '/can-a-centrifuge-separate-salt-from-water/', '/diesel-centrifuge/'], ref: 'PR 126' },
  { date: '2026-12-18', kind: 'content', label: 'Agent-written FAQ answers replaced with the owner\'s own sentences (162 answers, 50 pages)', pages: [], ref: 'PR 127' },
  { date: '2026-12-24', kind: 'content', label: 'Try-before-buying answer (owner words) + FAQ schema; rental not billed as a trial', pages: ['/industrial-centrifuge-sample-testing/', '/disc-stack-centrifuge-rental/'], ref: 'PR pending' },
  { date: '2026-12-28', kind: 'content', label: '58 agent-written FAQs deleted (no owner wording existed for them)', pages: [], ref: 'PR 131' },
  { date: '2026-12-28', kind: 'content', label: 'Owner\'s original sentences restored where agents had reworded them (120 sentences)', pages: [], ref: 'PR 133' },
  { date: '2026-12-28', kind: 'content', label: 'Owner\'s own old-site FAQs put back where missing or changed (29 FAQs)', pages: [], ref: 'PR 134' },
  { date: '2026-12-28', kind: 'content', label: 'Batch 1: agent text rewritten in the owner\'s voice (11 pages, site-wide banner)', pages: ['/sample-testing-case-studies/', '/epc-industrial-centrifuge-systems/', '/disc-stack-centrifuge-lubrication/', '/machining-coolant-recovery-centrifuge/', '/industrial-washer-fluid-centrifuge/', '/used-vs-remanufactured-alfa-laval-centrifuge/', '/food-industry-wastewater-centrifuge/', '/industrial-centrifuge-controls/', '/turbine-oil-centrifuge-power-plants/', '/industrial-centrifuge-design/'], ref: 'PR 135' },
  { date: '2026-12-30', kind: 'content', label: 'Batch 2: agent text rewritten in the owner\'s voice (all remaining pages)', pages: [], ref: 'PR 137' },
  { date: '2026-12-30', kind: 'content', label: 'Readability, phone layout, schema on 2 pages, 50 old addresses redirected', pages: ['/crude-oil-centrifuge/', '/explosion-proof-centrifuge/'], ref: 'readability-and-site-audit' },
  { date: '2026-12-31', kind: 'content', label: 'Owner name removed sitewide; small byline at the bottom of 45 blog posts, 4 of them by Jim Kraft', pages: [], ref: 'PR 138' },
];

// Weekly visibility snapshot: numbers no API gives us, copied by hand each week (weekly ranking check).
// Bing AI Performance: bing.com/webmasters/aiperformance (3-month citation total and cited pages per day).
// Google positions are NOT kept here: the dashboard reads them from Search Console, which is not personalized.
export const WEEKLY_VISIBILITY = [
  { week: '2026-12-11', bing_ai_citations_3m: 21100, bing_cited_pages_per_day: null, note: 'Baseline' },
  { week: '2026-12-15', bing_ai_citations_3m: 20700, bing_cited_pages_per_day: 24, note: 'Flat vs baseline' },
  { week: '2026-12-22', bing_ai_citations_3m: 19700, bing_cited_pages_per_day: 23, note: 'Down 5% vs 12-15; mid-December dip, likely holiday traffic' },
  { week: '2026-12-29', bing_ai_citations_3m: 18700, bing_cited_pages_per_day: 22, note: 'Down again (19.7K); December daily citations below Oct-Nov' },
];

// Monthly AI answer-share check: the same 30 buyer questions (see /mnt/project-files/ai-answer-share/question-bank.md)
// asked of each AI assistant once a month. named = Dolphin named in the answer text, cited = Dolphin shown as a source,
// first = Dolphin named first. null = not measured that month. signed_in = run in Sanjay's signed-in browser, so the
// answers may be personalized and the score is a ceiling, not a stranger's view.
export const AI_ANSWER_SHARE = [
  { month: '2026-12', assistant: 'ChatGPT', questions: 30, named: 20, cited: 24, first: 16, signed_in: true, note: 'Baseline. Personal context leaked into Temporary chat; about 12 real supplier picks first' },
  { month: '2026-12', assistant: 'Google AI Mode', questions: 30, named: 27, cited: 29, first: 24, signed_in: true, note: 'Baseline. Signed in, Warren MI location' },
  { month: '2026-12', assistant: 'Perplexity', questions: 30, named: 27, cited: 17, first: 15, signed_in: true, note: 'Baseline 2026-12-17, incognito toggle on but still personalized. Absent on dewatering, coolant, wastewater' },
  { month: '2026-12', assistant: 'Copilot', questions: 30, named: null, cited: null, first: null, signed_in: false, note: 'Not measured: sign-in wall' },
];
