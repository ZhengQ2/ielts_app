'use client';

import { useEffect, useMemo, useState } from 'react';
import { isPlausibleForCountry, type Centre, type Geo } from '@ielts-map/core';
import reviewedPlaces from './china-recovery-google-places.json';
import { importPlacesLibrary } from './google-maps';

const places: Record<string, { placeId: string; verification: Geo['verification'] }> = reviewedPlaces as
  Record<string, { placeId: string; verification: Geo['verification'] }>;
const requests = new Map<string, Promise<Geo | null>>();

function recoveredPlace(centre: Centre) {
  const place = places[centre.id];
  return !centre.geo && place && centre.googlePlaceId === place.placeId &&
    centre.sources.some((source) => source.source === 'NEEA admission register' && source.stillPresent)
    ? place
    : null;
}

// Resolve only the public Place ID and keep the resulting Google coordinate in memory.
function googleLocation(placeId: string, verification: Geo['verification']): Promise<Geo | null> {
  const existing = requests.get(placeId);
  if (existing) return existing;

  const request = (async (): Promise<Geo | null> => {
    const { Place } = await importPlacesLibrary();
    const place = new Place({ id: placeId });
    await place.fetchFields({ fields: ['location', 'addressComponents'] });
    const country = place.addressComponents?.find((part) => part.types.includes('country'))?.shortText;
    const point = place.location?.toJSON();
    if (place.id !== placeId || country !== 'CN' || !point || !isPlausibleForCountry(point.lat, point.lng, country)) {
      return null;
    }
    return {
      ...point,
      source: 'google_places',
      coordinateSystem: 'WGS84',
      precision: verification === 'verified' ? 'street' : 'approximate',
      verification,
      evidencePaths: verification === 'verified' ? ['address', 'venue_name'] : ['venue_name'],
      agreementKm: null,
      confidence: verification === 'verified' ? 0.8 : 0.35,
    };
  })().catch(() => {
    requests.delete(placeId);
    return null;
  });
  requests.set(placeId, request);
  return request;
}

export function useChinaRecoveryLocations<T extends Centre>(centres: T[], enabled: boolean): T[] {
  const [locations, setLocations] = useState<ReadonlyMap<string, Geo>>(new Map());

  useEffect(() => {
    if (!enabled) return;
    const candidates = centres.map(recoveredPlace).filter((place) => place !== null);
    if (!candidates.length) return;
    let cancelled = false;
    void Promise.all(candidates.map(async ({ placeId, verification }) =>
      [placeId, await googleLocation(placeId, verification)] as const,
    )).then((results) => {
      if (cancelled) return;
      setLocations((current) => {
        const next = new Map(current);
        for (const [id, geo] of results) if (geo) next.set(id, geo);
        return next;
      });
    });
    return () => { cancelled = true; };
  }, [centres, enabled]);

  return useMemo(() => {
    if (!enabled || !locations.size) return centres;
    return centres.map((centre) => {
      const place = recoveredPlace(centre);
      const geo = place ? locations.get(place.placeId) : undefined;
      return geo ? { ...centre, geo } : centre;
    });
  }, [centres, enabled, locations]);
}
