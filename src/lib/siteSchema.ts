/**
 * Sitewide entity schema for Dolphin Centrifuge.
 *
 * One Organization node and one Person node, both with stable @id values, so
 * search engines and AI crawlers resolve every page to the same two entities:
 *   1. Dolphin Centrifuge, the independent specialist in Alfa Laval centrifuges.
 *   2. Sanjay Prabhu, MSME, the engineer behind the company.
 *
 * Rendered once per page by BaseLayout. If a page already ships its own
 * top-level Organization node, BaseLayout extends that node instead of adding
 * a second one.
 */

export const SITE_URL = 'https://dolphincentrifuge.com';
export const ORGANIZATION_ID = `${SITE_URL}/#organization`;
export const PERSON_PROFILE_PATH = '/authors/sanjay-prabhu/';
export const PERSON_PROFILE_URL = `${SITE_URL}${PERSON_PROFILE_PATH}`;
export const PERSON_PROFILE_PAGE_ID = `${PERSON_PROFILE_URL}#profile`;
export const PERSON_ID = `${PERSON_PROFILE_URL}#person`;
export const PERSON_JSON_URL = `${SITE_URL}/authors/sanjay-prabhu.json`;

export const SANJAY_LINKEDIN_URL =
  'https://www.linkedin.com/in/sanjay-prabhu-a987085';
export const SANJAY_EXTERNAL_AUTHOR_URL =
  'https://www.machinerylubrication.com/Authors/Detail/2429';
export const SANJAY_WIKIDATA_URL = 'https://www.wikidata.org/wiki/Q141688558';
export const ORG_WIKIDATA_URL = 'https://www.wikidata.org/wiki/Q141688553';
export const UARK_THESIS_RECORD_URL =
  'https://onesearch.uark.edu/permalink/01UARK_INST/6np6g9/alma991022032739707336';
export const UARK_COMMENCEMENT_RECORD_URL =
  'https://archive.org/details/1991-05_202504/page/n48/mode/1up';
export const UARK_SENIOR_WALK_URL =
  'https://www.uark.edu/about/senior-walk/?year=1991#find';
export const UARK_SENIOR_WALK_DATA_URL =
  'https://campusdata.uark.edu/apiv2/map/seniorwalklist/1991';

/** Canonical positioning line (docs/DAYLIGHT_PLAN.md, "The message"). */
export const ORG_POSITIONING =
  'Dolphin Centrifuge is the independent specialist in Alfa Laval centrifuges: remanufactured machines, turnkey systems, parts, and service, built on the Alfa Laval experience of its founder, Sanjay Prabhu, since 1986.';

/** Independence statement. Dolphin is never described as authorized or affiliated. */
export const ORG_NON_AFFILIATION =
  'Dolphin Centrifuge is an independent remanufacturer and supplier of Alfa Laval centrifuges. It is not affiliated with or a distributor for Alfa Laval.';

/**
 * Social profiles carried over from the previous WordPress site's footer links
 * (found in the repo's WordPress export). Nothing here is invented.
 */
export const ORG_SAME_AS = [
  'https://www.facebook.com/dolphincentrifuge',
  'https://www.linkedin.com/company/dolphin-centrifuge',
  'https://www.youtube.com/@dolphincentrifuge-industri1657',
  'https://twitter.com/DCentrifuge',
  'https://www.instagram.com/dolphin_centrifuge',
  ORG_WIKIDATA_URL,
];

export const ORG_KNOWS_ABOUT = [
  'Alfa Laval centrifuges',
  'disc stack centrifuges',
  'decanter centrifuges',
  'centrifuge remanufacturing',
  'industrial oil purification',
  'Turbine oil purification for power plants',
  'Hazardous area centrifuge systems',
  'Food processing wastewater centrifuges',
  'Centrifuge repair and overhaul',
];

export const universityOfArkansasJsonLd = {
  '@type': 'CollegeOrUniversity',
  name: 'University of Arkansas',
  url: 'https://www.uark.edu/',
  address: {
    '@type': 'PostalAddress',
    addressLocality: 'Fayetteville',
    addressRegion: 'AR',
    addressCountry: 'US',
  },
};

export const sanjayCredentialEvidenceJsonLd = [
  {
    '@type': 'WebPage',
    name: 'University of Arkansas Libraries thesis catalog record',
    url: UARK_THESIS_RECORD_URL,
  },
  {
    '@type': 'DigitalDocument',
    name: 'University of Arkansas May 1991 commencement program, printed page 47',
    url: UARK_COMMENCEMENT_RECORD_URL,
  },
  {
    '@type': 'WebPage',
    name: 'University of Arkansas Senior Walk record',
    url: UARK_SENIOR_WALK_URL,
  },
];

/**
 * Canonical Person node for Sanjay Prabhu.
 *
 * The degree is deliberately year-neutral. LinkedIn shows attendance through
 * 1990, while the University's public thesis, commencement and Senior Walk
 * records are dated 1991. The public institutional records conclusively
 * corroborate the credential, but an exact conferral date is not inferred.
 */
export const sanjayPrabhuPersonJsonLd = {
  '@type': 'Person',
  '@id': PERSON_ID,
  name: 'Sanjay Prabhu',
  additionalName: 'K.',
  alternateName: 'Sanjay K. Prabhu',
  honorificSuffix: 'M.S.M.E.',
  jobTitle: 'Owner and Chief Engineer',
  description:
    'Mechanical engineer with an M.S.M.E. from the University of Arkansas who leads centrifuge application engineering, Alfa Laval centrifuge remanufacturing, and turnkey separation-system design at Dolphin Centrifuge, with centrifuge experience since 1986.',
  url: PERSON_PROFILE_URL,
  mainEntityOfPage: { '@id': PERSON_PROFILE_PAGE_ID },
  worksFor: { '@id': ORGANIZATION_ID },
  sameAs: [SANJAY_LINKEDIN_URL, SANJAY_EXTERNAL_AUTHOR_URL, SANJAY_WIKIDATA_URL],
  subjectOf: [
    ...sanjayCredentialEvidenceJsonLd,
    {
      '@type': 'ProfilePage',
      name: 'Sanjay Prabhu author profile at Machinery Lubrication',
      url: SANJAY_EXTERNAL_AUTHOR_URL,
    },
  ],
  knowsAbout: [
    'Alfa Laval centrifuges',
    'Disc stack centrifuges',
    'Decanter centrifuges',
    'Centrifuge remanufacturing',
    'Industrial fluid separation',
    'Turnkey centrifuge system design',
    'Turbine oil purification for power plants',
    'Hazardous area centrifuge systems',
    'Food processing wastewater centrifuges',
    'Centrifuge repair and overhaul',
  ],
  alumniOf: universityOfArkansasJsonLd,
  hasCredential: [
    {
      '@type': 'EducationalOccupationalCredential',
      name: 'Master of Science in Mechanical Engineering',
      alternateName: 'M.S.M.E.',
      credentialCategory: "Master's degree",
      recognizedBy: universityOfArkansasJsonLd,
      description:
        'Master of Science in Mechanical Engineering from the University of Arkansas, corroborated by public University thesis, commencement, and Senior Walk records.',
      subjectOf: sanjayCredentialEvidenceJsonLd,
    },
    {
      '@type': 'EducationalOccupationalCredential',
      name: 'Bachelor of Engineering',
      alternateName: 'B.E.',
      credentialCategory: "Bachelor's degree",
      recognizedBy: {
        '@type': 'CollegeOrUniversity',
        name: 'University of Poona',
      },
      description:
        'Prior Bachelor of Engineering degree recorded in the University of Arkansas May 1991 commencement program.',
      subjectOf: [sanjayCredentialEvidenceJsonLd[1]],
    },
  ],
  identifier: {
    '@type': 'PropertyValue',
    propertyID: 'University of Arkansas Libraries thesis catalog record',
    value: 'alma991022032739707336',
    url: UARK_THESIS_RECORD_URL,
  },
};

/** Canonical sitewide Organization node. */
export const dolphinOrganizationJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'Organization',
  '@id': ORGANIZATION_ID,
  name: 'Dolphin Centrifuge',
  url: SITE_URL,
  logo: `${SITE_URL}/images/homepage/dolphin-centrifuge-logo.png`,
  image: `${SITE_URL}/images/homepage/dolphin-centrifuge-logo.png`,
  description: ORG_POSITIONING,
  slogan: ORG_POSITIONING,
  disambiguatingDescription: ORG_NON_AFFILIATION,
  foundingDate: '2002',
  telephone: '+1-248-522-2573',
  email: 'sales@dolphincentrifuge.com',
  address: {
    '@type': 'PostalAddress',
    streetAddress: '24248 Gibson Dr',
    addressLocality: 'Warren',
    addressRegion: 'MI',
    postalCode: '48089',
    addressCountry: 'US',
  },
  areaServed: 'Worldwide',
  knowsAbout: ORG_KNOWS_ABOUT,
  employee: sanjayPrabhuPersonJsonLd,
  sameAs: ORG_SAME_AS,
};

export const REMANUFACTURING_SERVICE_ID = `${SITE_URL}/#remanufacturing-service`;

const remanufacturedFamilyOffer = (name: string, path: string) => ({
  '@type': 'Offer',
  itemOffered: { '@type': 'Thing', name, url: `${SITE_URL}${path}` },
});

/**
 * Sitewide Service node for the remanufacturing program. Offers carry no
 * price and no availability: price and stock are confirmed per quote.
 */
export const remanufacturingServiceJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'Service',
  '@id': REMANUFACTURING_SERVICE_ID,
  name: 'Alfa Laval centrifuge remanufacturing',
  serviceType: 'Centrifuge remanufacturing',
  description:
    'Alfa Laval centrifuges remanufactured to the published reconditioning standard, test run at rated speed, with a 6-month mechanical warranty and never sold as-is.',
  url: `${SITE_URL}/centrifuge-reconditioning-standard/`,
  provider: { '@id': ORGANIZATION_ID },
  areaServed: 'Worldwide',
  hasOfferCatalog: {
    '@type': 'OfferCatalog',
    name: 'Remanufactured Alfa Laval centrifuges',
    itemListElement: [
      remanufacturedFamilyOffer('Alfa Laval WHPX disc stack centrifuges', '/alfa-laval-whpx-510-centrifuge/'),
      remanufacturedFamilyOffer('Alfa Laval MOPX disc stack centrifuges', '/alfa-laval-mopx-209-centrifuge/'),
      remanufacturedFamilyOffer('Alfa Laval MAPX disc stack centrifuges', '/centrifuges/dmpx-010/'),
      remanufacturedFamilyOffer('Alfa Laval MAB disc stack centrifuges', '/alfa-laval-mab-centrifuge/'),
      remanufacturedFamilyOffer('Alfa Laval WSPX disc stack centrifuges', '/alfa-laval-wspx-307/'),
      remanufacturedFamilyOffer('Alfa Laval NX decanter centrifuges', '/alfa-laval-nx-418-decanter-centrifuge/'),
      remanufacturedFamilyOffer('Alfa Laval CHNX decanter centrifuges', '/alfa-laval-chnx-418-decanter/'),
      remanufacturedFamilyOffer('Alfa Laval G2 decanter centrifuges', '/alfa-laval-g2-40-decanter/'),
      remanufacturedFamilyOffer('Sharples P-3000 decanter centrifuge', '/sharples-p-3000-decanter/'),
      remanufacturedFamilyOffer('Sharples P-3400 decanter centrifuge', '/sharples-p-3400-decanter/'),
    ],
  },
};

/* ── small shared schema helpers ─────────────────────────────────────────── */

export const schemaTypes = (schema: any): string[] => {
  const type = schema?.['@type'];
  return (Array.isArray(type) ? type : [type]).filter(Boolean).map(String);
};

export const hasSchemaValue = (value: any): boolean => {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.some(hasSchemaValue);
  return true;
};

const isPlainObject = (value: any): boolean =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Extends a page's own Organization node with the sitewide values it is
 * missing. Existing page values always win; knowsAbout is unioned so the
 * Alfa Laval entries are present everywhere.
 */
export const mergeOrganizationSchema = (existing: Record<string, any>) => {
  const merged: Record<string, any> = { ...existing };
  for (const [key, value] of Object.entries(dolphinOrganizationJsonLd)) {
    if (key === 'knowsAbout') continue;
    if (!hasSchemaValue(merged[key])) merged[key] = value;
  }
  const current = Array.isArray(merged.knowsAbout)
    ? merged.knowsAbout
    : hasSchemaValue(merged.knowsAbout)
      ? [merged.knowsAbout]
      : [];
  const seen = new Set(current.map((entry: any) => String(entry).toLowerCase()));
  merged.knowsAbout = [
    ...current,
    ...ORG_KNOWS_ABOUT.filter((entry) => !seen.has(entry.toLowerCase())),
  ];
  return merged;
};

/** True when a schema value refers to Dolphin Centrifuge itself. */
export const isDolphinOrganizationNode = (value: any): boolean => {
  if (!hasSchemaValue(value)) return false;
  if (typeof value === 'string') return DOLPHIN_ORG_NAMES.has(value.trim().toLowerCase());
  if (Array.isArray(value)) return value.every(isDolphinOrganizationNode);
  if (isPlainObject(value)) {
    if (String(value['@id'] || '') === ORGANIZATION_ID) return true;
    return DOLPHIN_ORG_NAMES.has(String(value.name || '').trim().toLowerCase());
  }
  return false;
};

const SANJAY_PATTERN = /^sanjay\s+prabhu\b/i;
const DOLPHIN_ORG_NAMES = new Set(['dolphin centrifuge', 'dolphin centrifuge llc']);
/** Keys where a nested "Dolphin Centrifuge" Organization safely means the company itself. */
const ORG_REFERENCE_KEYS = new Set(['publisher', 'worksFor', 'seller', 'provider']);

const normalizePersonNode = (node: Record<string, any>) => {
  node.name = 'Sanjay Prabhu';
  node.additionalName = sanjayPrabhuPersonJsonLd.additionalName;
  node.alternateName = sanjayPrabhuPersonJsonLd.alternateName;
  node.honorificSuffix = sanjayPrabhuPersonJsonLd.honorificSuffix;
  node['@id'] = PERSON_ID;
  node.jobTitle = sanjayPrabhuPersonJsonLd.jobTitle;
  node.description = sanjayPrabhuPersonJsonLd.description;
  node.url = PERSON_PROFILE_URL;
  node.mainEntityOfPage = sanjayPrabhuPersonJsonLd.mainEntityOfPage;
  node.worksFor = { '@id': ORGANIZATION_ID };
  node.sameAs = sanjayPrabhuPersonJsonLd.sameAs;
  node.subjectOf = sanjayPrabhuPersonJsonLd.subjectOf;
  node.alumniOf = sanjayPrabhuPersonJsonLd.alumniOf;
  node.hasCredential = sanjayPrabhuPersonJsonLd.hasCredential;
  node.identifier = sanjayPrabhuPersonJsonLd.identifier;

  const currentKnowledge = Array.isArray(node.knowsAbout)
    ? node.knowsAbout
    : hasSchemaValue(node.knowsAbout)
      ? [node.knowsAbout]
      : [];
  const seen = new Set(currentKnowledge.map((entry: any) => String(entry).toLowerCase()));
  node.knowsAbout = [
    ...currentKnowledge,
    ...sanjayPrabhuPersonJsonLd.knowsAbout.filter(
      (entry) => !seen.has(entry.toLowerCase()),
    ),
  ];
};

/**
 * Gives the page's own Article nodes (top-level schemas and @graph members;
 * nested cited works are left alone) the two fields they lack:
 *  - dateModified: the page source's last git change (config/sitemap-lastmod.mjs,
 *    the same date as the sitemap <lastmod>); nothing when that date is unknown.
 *  - mainEntityOfPage: the page's own "<canonical>#webpage" node when the page
 *    ships one, otherwise an inline WebPage for the canonical URL.
 * A value already written on the page always wins and is never changed.
 * Known weakness, kept on purpose: the git date moves whenever a sitewide sweep
 * commit touches a page (wording sweeps across 30 to 140+ pages), so it is the
 * last source change, not always the last real content review. The sitemap
 * lastmod has the same weakness; keeping the two equal is deliberate.
 */
export const addArticlePageFields = (
  schemas: Record<string, any>[],
  canonical: string,
  dateModified: string | undefined,
): Record<string, any>[] => {
  const webPageId = `${canonical}#webpage`;
  const hasWebPageNode = (value: any): boolean => {
    if (Array.isArray(value)) return value.some(hasWebPageNode);
    if (!isPlainObject(value)) return false;
    if (value['@id'] === webPageId && schemaTypes(value).some((type) => /Page$/.test(type))) return true;
    return Object.values(value).some(hasWebPageNode);
  };
  const mainEntityOfPage = hasWebPageNode(schemas)
    ? { '@id': webPageId }
    : { '@type': 'WebPage', '@id': canonical };
  const fill = (node: any): any => {
    if (!isPlainObject(node) || !schemaTypes(node).includes('Article')) return node;
    const filled = { ...node };
    if (dateModified && !hasSchemaValue(filled.dateModified)) filled.dateModified = dateModified;
    if (!hasSchemaValue(filled.mainEntityOfPage)) filled.mainEntityOfPage = mainEntityOfPage;
    return filled;
  };
  // A page may pass a nested array of schemas; those entries are still top level.
  const fillTop = (schema: any): any => {
    if (Array.isArray(schema)) return schema.map(fillTop);
    const top = fill(schema);
    return Array.isArray(top?.['@graph']) ? { ...top, '@graph': top['@graph'].map(fill) } : top;
  };
  return schemas.map(fillTop);
};

/**
 * Walks a schema tree and pins the two site entities together:
 *  - every "Sanjay Prabhu" Person node gets the canonical name, MSME suffix
 *    and @id, so all author nodes resolve to one person;
 *  - publisher/worksFor/seller/provider Organization nodes named
 *    "Dolphin Centrifuge" get the canonical Organization @id.
 * Canonical identity and credential fields overwrite page-local copies so an
 * article cannot accidentally publish a stale title, URL, or degree claim.
 * Page-specific knowsAbout values are retained and unioned with the canonical
 * expertise list.
 */
export const linkSiteEntities = (value: any, parentKey?: string): any => {
  if (Array.isArray(value)) return value.map((entry) => linkSiteEntities(entry, parentKey));
  if (!isPlainObject(value)) return value;

  const node: Record<string, any> = { ...value };
  const types = schemaTypes(node);

  if (types.includes('Person') && SANJAY_PATTERN.test(String(node.name || ''))) {
    normalizePersonNode(node);
  }

  if (
    parentKey &&
    ORG_REFERENCE_KEYS.has(parentKey) &&
    types.includes('Organization') &&
    DOLPHIN_ORG_NAMES.has(String(node.name || '').trim().toLowerCase()) &&
    !hasSchemaValue(node['@id'])
  ) {
    node['@id'] = ORGANIZATION_ID;
  }

  for (const [key, child] of Object.entries(node)) {
    if (key === '@id' || key === '@type' || key === '@context') continue;
    node[key] = linkSiteEntities(child, key);
  }
  return node;
};
