import { BRITISH_COUNCIL_CHINA_OSR_GUIDE } from './after-test.ts';
import { offeringModule } from './offerings.ts';
import type { Centre, CentreSourceRef } from './types.ts';

export interface ChinaOsrVenue {
  sourceName: string;
  address: string;
}

interface RetakeOnlyCentre {
  id: string;
  name: string;
  city: string;
}

export type ChinaOsrRecord = ChinaOsrVenue & (
  | { fullTestSlug: string; fullTestAddress: string; fallback?: RetakeOnlyCentre }
  | RetakeOnlyCentre
);

export interface ChinaOsrSnapshot {
  generatedAt: string | null;
  records: ChinaOsrRecord[];
}

export interface ChinaFullTestRecovery {
  generatedAt: string | null;
  centres: Centre[];
}

export function applyChinaFullTestRecovery(
  active: readonly Centre[],
  recovery: ChinaFullTestRecovery,
): Centre[] {
  const identities = new Set<string>();
  const addresses = new Set<string>();
  const addressKey = (address: string) => address.normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
  const identity = ({ id, ieltsOrgSlug, mergedSlugs }: Centre) => [id, ieltsOrgSlug, ...mergedSlugs];
  for (const centre of active) {
    for (const key of identity(centre)) identities.add(key);
    if (centre.operator === 'British Council' && centre.address.country === 'CN') {
      addresses.add(addressKey(centre.address.raw));
    }
  }
  const combined = [...active];
  for (const centre of recovery.centres) {
    const keys = identity(centre);
    const address = addressKey(centre.address.raw);
    if (keys.some((key) => identities.has(key)) || addresses.has(address)) continue;
    for (const key of keys) identities.add(key);
    addresses.add(address);
    combined.push(centre);
  }
  return combined;
}

export function isChinaFullTestCentre(centre: Centre): boolean {
  return centre.operator === 'British Council' && centre.address.country === 'CN' &&
    centre.isPublishable && !centre.oneSkillRetakeOnly && centre.offerings.some((offering) => {
      const module = offeringModule(offering);
      return offering.kind !== 'osr' && offering.format === 'computer_delivered' &&
        (module === 'academic' || module === 'general_training');
    });
}

export function applyChinaOsrSnapshot(
  centres: readonly Centre[],
  snapshot: ChinaOsrSnapshot,
): Centre[] {
  const { generatedAt } = snapshot;
  if (!generatedAt) return [...centres];

  const fullTestRecords = new Map(snapshot.records.flatMap((record) =>
    'fullTestSlug' in record ? [[record.fullTestSlug, record] as const] : [],
  ));
  const ids = new Set(centres.map((centre) => centre.id));
  const slugs = new Set(centres.flatMap((centre) => [centre.ieltsOrgSlug, ...centre.mergedSlugs]));
  const matchedRecords = new Set<ChinaOsrRecord>();
  const sourceFor = (externalSlug: string): CentreSourceRef => ({
    source: 'British Council China',
    externalSlug,
    url: BRITISH_COUNCIL_CHINA_OSR_GUIDE,
    seenAt: generatedAt,
    stillPresent: true,
  });

  const combined = centres.map((centre) => {
    if (!isChinaFullTestCentre(centre)) return centre;
    const record = [centre.ieltsOrgSlug, ...centre.mergedSlugs]
      .map((slug) => fullTestRecords.get(slug))
      .find((candidate) => candidate?.fullTestAddress === centre.address.raw);
    if (!record) return centre;
    matchedRecords.add(record);
    return {
      ...centre,
      offersOneSkillRetake: true,
      sources: [...centre.sources, sourceFor(record.fullTestSlug)],
    };
  });

  for (const record of snapshot.records) {
    if (matchedRecords.has(record)) continue;
    const retake = 'id' in record ? record : record.fallback;
    if (!retake || ids.has(retake.id) || slugs.has(retake.id)) continue;
    ids.add(retake.id);
    combined.push({
      id: retake.id,
      ieltsOrgSlug: retake.id,
      name: retake.name,
      operator: 'British Council',
      operatorSource: 'name',
      externalId: null,
      mergedSlugs: [],
      address: {
        raw: record.address,
        lines: [record.address],
        city: retake.city,
        citySource: 'address_rule',
        region: null,
        postcode: null,
        country: 'CN',
      },
      contact: { phones: [], emails: [], websites: [] },
      phone: null,
      geo: null,
      googlePlaceId: null,
      formats: [],
      offerings: [],
      priceFromText: null,
      parsedPriceFrom: null,
      parsedCurrency: null,
      bookingUrl: null,
      offersOneSkillRetake: true,
      oneSkillRetakeOnly: true,
      isPublishable: true,
      confidence: 1,
      sources: [sourceFor(retake.id)],
      firstSeenAt: generatedAt,
      lastSeenAt: generatedAt,
    });
  }
  return combined;
}
