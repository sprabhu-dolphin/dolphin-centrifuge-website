/**
 * Blog posts that carry an author byline.
 *
 * Owner ruling 2026-12-30: his name appears only on these pages, once, at the
 * very bottom. Product, service, company and category pages do not name him.
 * Add a slug here when a new article is published.
 */
export const ARTICLE_SLUGS = new Set<string>([
  'alfa-laval-centrifuge-selection-guide',
  'buying-used-alfa-laval-centrifuge-ebay-auction',
  'can-a-centrifuge-separate-salt-from-water',
  'centrifugal-filter',
  'centrifuge-clogged-bowl-discs',
  'centrifuge-product-loss-during-discharge',
  'centrifuge-rcf-rpm-difference-calculation',
  'crude-oil-tank-bottom-recovery-centrifuge',
  'decanter-centrifuge-differential-speed',
  'decanter-centrifuge-optimization',
  'decanter-centrifuge-pond-depth',
  'decanter-centrifuge-vibration',
  'difference-between-decanter-centrifuge-disc-centrifuge',
  'disadvantages-disc-stack-centrifuge',
  'disc-centrifuge-backpressure',
  'disc-centrifuge-cannot-reach-operating-speed',
  'disc-centrifuge-friction-clutch',
  'disc-centrifuge-parts-glossary',
  'disc-centrifuge-purifier-clarifier-difference',
  'disc-centrifuge-troubleshoot-bowl',
  'disc-centrifuge-troubleshooting-paring-disc-block',
  'disc-stack-centrifuge-bad-separation',
  'disc-stack-centrifuge-capacity',
  'disc-stack-centrifuge-efficiency',
  'disc-stack-centrifuge-faq',
  'disc-stack-centrifuge-installation',
  'disc-stack-centrifuge-liquid-seal-break',
  'disc-stack-centrifuge-lubrication',
  'disc-stack-centrifuge-mechanical-issues-fixes',
  'disc-stack-centrifuge-operating-water',
  'disc-stack-centrifuge-options',
  'disc-stack-centrifuge-performance',
  'disc-stack-centrifuge-remove-metals-ash-used-oil',
  'disc-stack-centrifuge-sludge-ejection-cycle-time',
  'disc-stack-centrifuge-troubleshooting-bowl-leaking',
  'disc-stack-centrifuge-vibration',
  'ethanol-extraction-centrifuges-technical-comparison',
  'extrusion-industry-centrifuge-application',
  'industrial-wastewater-centrifuge-silicon-wafer-facility',
  'picking-the-right-industrial-centrifuge',
  'pyrolysis-oil-centrifuge',
  'smallest-industrial-centrifuges',
  'used-vs-remanufactured-alfa-laval-centrifuge',
  'waste-oil-centrifuge-case-study-marine-and-industrial-waste-oil-recovery',
  'waste-oil-emulsion-centrifuge',
]);

export const isArticlePage = (pathname: string): boolean =>
  ARTICLE_SLUGS.has(pathname.replace(/^\/+|\/+$/g, ''));

/**
 * Posts credited to Jim Kraft on the old WordPress site (LW.xml dc:creator).
 * Owner ruling 2026-12-31: every old post credited to Jim stays with Jim; aim for
 * about 10-15% of the blog, new ones on controls.
 * Only add a post here if Jim wrote it.
 */
export const JIM_KRAFT_SLUGS = new Set<string>([
  'centrifuge-rcf-rpm-difference-calculation',
  'crude-oil-tank-bottom-recovery-centrifuge',
  'decanter-centrifuge-vibration',
  'disc-stack-centrifuge-efficiency',
  'disc-stack-centrifuge-vibration',
  'waste-oil-emulsion-centrifuge',
]);

export const isJimKraftPost = (pathname: string): boolean =>
  JIM_KRAFT_SLUGS.has(pathname.replace(/^\/+|\/+$/g, ''));
