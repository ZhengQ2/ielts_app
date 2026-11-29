import fs from 'node:fs/promises';
import type { Centre, ParsedCentre } from '@ielts-map/core';
import { geoProvenance, pickCanonical } from '@ielts-map/core';
import { addressesCosmeticallyEqual, parseAddress } from './address.ts';

export interface HistoricalCentre {
  archivedAt: string;
  centre: Centre;
}

export async function readCentreHistory(file: string): Promise<HistoricalCentre[]> {
  const raw = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (raw === null) return [];
  const archive = JSON.parse(raw) as { version: number; entries: HistoricalCentre[] };
  if (archive.version !== 1 || !Array.isArray(archive.entries)) {
    throw new Error(`Invalid centre history: ${file}`);
  }
  return archive.entries;
}

export function serializeCentreHistory(entries: HistoricalCentre[]): string {
  return `{"version":1,"entries":[\n${entries.map((entry) => JSON.stringify(entry)).join(',\n')}\n]}\n`;
}

export function centreSourceSlugs(centre: Centre): string[] {
  return [
    centre.ieltsOrgSlug,
    ...centre.mergedSlugs,
    ...centre.sources.map((source) => source.externalSlug),
  ];
}

function sameLocation(archived: Centre, incoming: Pick<Centre, 'address' | 'operator'>): boolean {
  return archived.operator === incoming.operator &&
    archived.address.country === incoming.address.country &&
    addressesCosmeticallyEqual(archived.address.raw, incoming.address.raw);
}

/** Keep the most recent retired record for each centre and address. */
export function archiveDepartedCentres(
  history: HistoricalCentre[],
  previous: Centre[],
  current: Centre[],
  archivedAt: string,
): HistoricalCentre[] {
  const currentById = new Map(current.map((centre) => [centre.id, centre]));
  const next = [...history];
  for (const centre of previous) {
    const active = currentById.get(centre.id);
    if (active && sameLocation(centre, active)) continue;

    const index = next.findIndex((entry) =>
      entry.centre.id === centre.id && sameLocation(entry.centre, centre),
    );
    const saved = next[index]?.centre;
    if (saved && saved.lastSeenAt >= centre.lastSeenAt) continue;

    const snapshot = structuredClone(centre);
    if (snapshot.geo) {
      const provenance = geoProvenance(snapshot.geo);
      if (provenance.origin === 'google_maps_platform' || provenance.displayRights !== 'any_basemap') {
        snapshot.geo = null;
        const sourceAddress = parseAddress(snapshot.address.lines, snapshot.address.country ?? undefined);
        snapshot.address.region = sourceAddress.region;
        snapshot.address.postcode = sourceAddress.postcode;
        if (snapshot.address.citySource === 'geocoder') {
          snapshot.address.city = sourceAddress.city;
          snapshot.address.citySource = sourceAddress.citySource ?? null;
        }
      }
    }
    snapshot.localizations = snapshot.localizations?.flatMap((entry) => {
      const name = entry.nameSource === 'admin' ? entry.name : null;
      const address = entry.addressSource === 'admin' ? entry.address : null;
      if (!name && !address) return [];
      return [{
        ...entry,
        name,
        address,
        nameSource: name ? 'admin' : null,
        addressSource: address ? 'admin' : null,
      }];
    });
    if (!snapshot.localizations?.length) delete snapshot.localizations;
    if (saved && saved.firstSeenAt < snapshot.firstSeenAt) snapshot.firstSeenAt = saved.firstSeenAt;
    // Keep a saved pin only when the newer record has no location evidence.
    if (!centre.geo && saved?.geo?.verification === 'verified') {
      snapshot.geo = saved.geo;
    }
    const entry = { archivedAt, centre: snapshot };
    if (index < 0) next.push(entry);
    else next[index] = entry;
  }
  return next.sort((a, b) =>
    a.centre.id.localeCompare(b.centre.id) || a.centre.address.raw.localeCompare(b.centre.address.raw),
  );
}

export function findHistoricalCentre(
  history: HistoricalCentre[],
  id: string,
  cluster: ParsedCentre[],
): Centre | undefined {
  const canonical = pickCanonical(cluster);
  const slugs = new Set(cluster.map((page) => page.slug));
  const matches = history.map((entry) => entry.centre).filter((centre) => sameLocation(centre, canonical));
  const direct = matches.find((centre) => centre.id === id);
  if (direct) return direct;
  const aliases = matches.filter((centre) => centreSourceSlugs(centre).some((slug) => slugs.has(slug)));
  return aliases.length === 1 ? aliases[0] : undefined;
}
