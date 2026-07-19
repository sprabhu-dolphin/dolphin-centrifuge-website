const SITE_URL = 'https://dolphincentrifuge.com';

const DOLPHIN_LINKEDIN_URL = 'https://www.linkedin.com/company/dolphin-centrifuge/';
const SANJAY_LINKEDIN_URL = 'https://www.linkedin.com/in/sanjay-prabhu-a987085/';

export const DOLPHIN_ORG = {
  '@context': 'https://schema.org',
  '@type': 'Organization',
  '@id': `${SITE_URL}/#organization`,
  name: 'Dolphin Centrifuge',
  url: SITE_URL,
  logo: `${SITE_URL}/images/homepage/dolphin-centrifuge-logo.png`,
  description: 'Dolphin Centrifuge specializes in Alfa Laval industrial centrifuge systems with 40+ years of expertise.',
  foundingDate: '1982',
  address: {
    '@type': 'PostalAddress',
    streetAddress: '24248 Gibson Dr',
    addressLocality: 'Warren',
    addressRegion: 'MI',
    postalCode: '48089',
    addressCountry: 'US',
  },
  telephone: '+1-248-522-2573',
  email: 'sales@dolphincentrifuge.com',
  sameAs: [
    DOLPHIN_LINKEDIN_URL,
  ],
};

export const DOLPHIN_ORG_REFERENCE = {
  '@type': 'Organization',
  '@id': DOLPHIN_ORG['@id'],
  name: DOLPHIN_ORG.name,
  url: DOLPHIN_ORG.url,
  sameAs: DOLPHIN_ORG.sameAs,
};

export const SANJAY_PERSON = {
  '@type': 'Person',
  '@id': `${SITE_URL}/about-dolphin-centrifuge/#sanjay-prabhu`,
  name: 'Sanjay Prabhu',
  honorificSuffix: 'M.S.M.E.',
  jobTitle: 'President',
  description: '40+ years of specialized experience in industrial centrifuge systems',
  url: `${SITE_URL}/about-dolphin-centrifuge/`,
  sameAs: [
    SANJAY_LINKEDIN_URL,
  ],
  worksFor: DOLPHIN_ORG_REFERENCE,
  alumniOf: {
    '@type': 'CollegeOrUniversity',
    name: 'University of Arkansas',
    address: {
      '@type': 'PostalAddress',
      addressLocality: 'Fayetteville',
      addressRegion: 'AR',
      addressCountry: 'US',
    },
  },
  hasCredential: {
    '@type': 'EducationalOccupationalCredential',
    name: 'Master of Science in Mechanical Engineering',
    credentialCategory: "Master's degree",
    description: 'Master of Science in Mechanical Engineering, University of Arkansas, Fayetteville, Class of 1990',
  },
  knowsAbout: [
    'Industrial centrifuges',
    'Disc stack centrifuges',
    'Decanter centrifuges',
    'Alfa Laval centrifuge systems',
    'Centrifuge repair and remanufacturing',
    'Waste oil separation',
    'Coolant recycling',
    'Industrial fluid separation',
  ],
};

const schemaTypes = (value: Record<string, any>): string[] => {
  const type = value?.['@type'];
  if (!type) return [];
  return Array.isArray(type) ? type : [type];
};

const normalizeName = (name: unknown): string => (
  typeof name === 'string'
    ? name.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim()
    : ''
);

const mergeSameAs = (existing: unknown, required: string[]): string[] => {
  const values = Array.isArray(existing)
    ? existing
    : typeof existing === 'string'
      ? [existing]
      : [];
  return Array.from(new Set([...values, ...required].filter((item) => typeof item === 'string' && item.trim())));
};

const isSanjayPerson = (value: Record<string, any>): boolean => {
  const types = schemaTypes(value);
  if (!types.includes('Person')) return false;
  const name = normalizeName(value.name);
  return name === 'sanjay prabhu' || name === 'sanjay prabhu msme';
};

const isDolphinOrganization = (value: Record<string, any>): boolean => {
  const types = schemaTypes(value);
  if (!types.includes('Organization') && !types.includes('LocalBusiness')) return false;
  return normalizeName(value.name) === 'dolphin centrifuge';
};

const withCanonicalSanjayPerson = (value: Record<string, any>): Record<string, any> => ({
  ...value,
  ...SANJAY_PERSON,
  sameAs: mergeSameAs(value.sameAs, SANJAY_PERSON.sameAs),
});

const withCanonicalDolphinOrganization = (value: Record<string, any>): Record<string, any> => ({
  ...value,
  '@id': value['@id'] || DOLPHIN_ORG_REFERENCE['@id'],
  url: value.url || DOLPHIN_ORG_REFERENCE.url,
  sameAs: mergeSameAs(value.sameAs, DOLPHIN_ORG_REFERENCE.sameAs),
});

export const normalizeSchemaIdentities = (schema: any): any => {
  if (Array.isArray(schema)) {
    return schema.map((item) => normalizeSchemaIdentities(item));
  }

  if (!schema || typeof schema !== 'object') return schema;

  const normalized = Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [key, normalizeSchemaIdentities(value)])
  );

  if (isSanjayPerson(normalized)) return withCanonicalSanjayPerson(normalized);
  if (isDolphinOrganization(normalized)) return withCanonicalDolphinOrganization(normalized);

  return normalized;
};
