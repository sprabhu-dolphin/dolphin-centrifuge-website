import { ORGANIZATION_ID } from './siteSchema';

export interface DolphinVideo {
  id: string;
  title: string;
  uploadDate: string;
  fact: string;
  /** ISO 8601 running time, e.g. PT4M23S. */
  duration?: string;
  /** Our own copy of the poster; the YouTube thumbnail is used when absent. */
  poster?: string;
}

export const DOLPHIN_VIDEOS = {
  motorOil: {
    id: '0Ex7AzpYuQY',
    title: 'Used Motor Oil Separation Test | Alfa Laval Disc Stack Centrifuge Pilot Run',
    uploadDate: '2025-12-26T15:41:42-05:00',
    fact: 'A used motor oil sample is run through an Alfa Laval disc stack centrifuge in a pilot run.',
  },
  pilot: {
    id: 'b-cnnYnrj5c',
    title: 'Pilot Test with Alfa Laval Disc Stack Centrifuge',
    uploadDate: '2026-03-08T19:30:03-04:00',
    fact: 'A pilot test run on an Alfa Laval disc stack centrifuge.',
  },
  trampOil: {
    id: 'rgCa6NbYtmE',
    title: 'Tramp Oil Out in 30 Seconds: Coolant Cleaning with Alfa Laval Disc Centrifuge',
    uploadDate: '2026-03-03T07:32:06-05:00',
    fact: 'Tramp oil is separated from coolant by an Alfa Laval disc centrifuge in about 30 seconds.',
  },
  trampOilTests: {
    id: 'oIqqmzbbaJ4',
    title: 'Tramp Oil & Coolant Separation Test | Alfa Laval Disc Stack Centrifuge | Dolphin Centrifuge',
    uploadDate: '2026-12-27T11:41:46-08:00',
    fact: 'Four lab-scale sample tests show tramp oil and water-based coolant leaving an Alfa Laval disc stack centrifuge as two separate streams, with before and after test tubes. A trace of oil was still visible on two of the three separated coolants.',
    duration: 'PT4M23S',
    poster: '/images/tramp-oil-centrifuge/tramp-oil-coolant-separation-test-video.webp',
  },
  bod: {
    id: 'xDEPdhmq9zQ',
    title: 'Alfa Laval Disc Stack Centrifuge for Wastewater BOD Reduction – Real Sample Test',
    uploadDate: '2025-10-18T13:58:58-04:00',
    fact: 'A real wastewater sample is run through an Alfa Laval disc stack centrifuge to reduce BOD.',
  },
} satisfies Record<string, DolphinVideo>;

export function videoJsonLd(v: DolphinVideo) {
  return {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: v.title,
    description: `${v.title}. ${v.fact}`,
    thumbnailUrl: v.poster ? `https://dolphincentrifuge.com${v.poster}` : `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
    uploadDate: v.uploadDate,
    ...(v.duration && { duration: v.duration }),
    embedUrl: `https://www.youtube-nocookie.com/embed/${v.id}`,
    contentUrl: `https://www.youtube.com/watch?v=${v.id}`,
    publisher: { '@id': ORGANIZATION_ID },
  };
}
