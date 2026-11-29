import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Centre, Geo, ParsedCentre } from '@ielts-map/core';
import { parseAddress } from '../src/address.ts';
import { GeocodeCache } from '../src/geocode.ts';
import { resolveCluster } from '../src/resolve.ts';
import { archiveDepartedCentres, findHistoricalCentre } from '../src/centre-history.ts';

const VERIFIED_PIN: Geo = {
  lat: 25.7618982,
  lng: -80.19118979999999,
  precision: 'rooftop',
  source: 'google',
  coordinateSystem: 'WGS84',
  verification: 'verified',
  evidencePaths: ['address', 'page_embed'],
  agreementKm: 0.01,
  confidence: 0.95,
};

function parsed(lines: string[]): ParsedCentre {
  return {
    slug: 'language-on-miami',
    url: 'https://ielts.org/test-centres/language-on-miami',
    name: 'LANGUAGE ON Miami',
    operator: 'IELTS USA',
    operatorSource: 'booking_domain',
    externalId: null,
    address: parseAddress(lines),
    contact: { phones: [], emails: [], websites: [] },
    phone: null,
    // Same building as the verified pin; an embed alone can never verify.
    embeddedGeo: { lat: 25.76191036, lng: -80.191296037, coordinateSystem: 'unknown' },
    offerings: [],
    bookingUrl: null,
    fetchedAt: '2026-11-08T00:00:00.000Z',
  } as ParsedCentre;
}

function prior(lines: string[]): Centre {
  // Only the fields the resolver reads from the previous record.
  return {
    address: parseAddress(lines),
    geo: VERIFIED_PIN,
    googlePlaceId: 'place-1',
    offersOneSkillRetake: false,
    oneSkillRetakeOnly: false,
  } as unknown as Centre;
}

const OLD = ['1201 Brickell Ave', 'Suite 205', 'Miami', 'Miami Metro', 'Florida', '33131'];

test('a verified pin survives a cosmetic address re-publication without any lookup', async () => {
  const cache = new GeocodeCache({ disabled: true });
  const centre = await resolveCluster(
    [parsed(['1201 Brickell Avenue', 'Suite 205', 'Miami', 'Miami Metro', 'Florida', '33131'])],
    cache,
    { previous: prior(OLD) },
  );
  assert.deepEqual(centre.geo, VERIFIED_PIN);
  assert.equal(centre.address.raw.includes('Brickell Avenue'), true, 'publishes the current source text');
  assert.equal(cache.stats.cacheHits + cache.stats.googleCalls + cache.stats.placesCalls, 0);
});

test('a substantive address change does not inherit the previous pin', async () => {
  const centre = await resolveCluster(
    [parsed(['1300 Brickell Avenue', 'Suite 205', 'Miami', 'Miami Metro', 'Florida', '33131'])],
    new GeocodeCache({ disabled: true }),
    { previous: prior(OLD) },
  );
  assert.notEqual(centre.geo?.verification, 'verified');
});

test('--regeocode still bypasses reuse for a cosmetic change', async () => {
  const centre = await resolveCluster(
    [parsed(['1201 Brickell Avenue', 'Suite 205', 'Miami', 'Miami Metro', 'Florida', '33131'])],
    new GeocodeCache({ disabled: true }),
    { previous: prior(OLD), regeocode: true },
  );
  assert.notEqual(centre.geo?.verification, 'verified');
});

test('re-archiving a centre retains newer evidence of a pin conflict', async () => {
  const geo: Geo = { ...VERIFIED_PIN, source: 'nominatim' };
  const centre = await resolveCluster([parsed(OLD)], new GeocodeCache({ disabled: true }), {
    previous: { ...prior(OLD), geo, googlePlaceId: null },
  });
  centre.lastSeenAt = '2026-09-01T00:00:00.000Z';
  const archive = archiveDepartedCentres([], [centre], [], '2026-09-02T00:00:00.000Z');
  const conflict: Geo = {
    ...geo, verification: 'conflicted', precision: 'approximate', agreementKm: 10, confidence: 0.2,
  };
  const latest = { ...centre, geo: conflict, lastSeenAt: '2026-10-01T00:00:00.000Z' };
  assert.deepEqual(
    archiveDepartedCentres(archive, [latest], [], '2026-10-02T00:00:00.000Z')[0]?.centre.geo,
    conflict,
  );

  const restricted = { ...latest, geo: { ...conflict, source: 'google' as const } };
  assert.equal(
    archiveDepartedCentres(archive, [restricted], [], '2026-10-02T00:00:00.000Z')[0]?.centre.geo,
    null,
  );
});

test('a returning centre re-resolves when its current embed disagrees with the archived pin', async () => {
  const geo: Geo = { ...VERIFIED_PIN, source: 'nominatim' };
  const listing = parsed(OLD);
  listing.embeddedGeo = { lat: 26.1, lng: -80.2, coordinateSystem: 'unknown' };
  const centre = await resolveCluster([listing], new GeocodeCache({ disabled: true }), {
    historical: { ...prior(OLD), geo, googlePlaceId: null },
  });
  assert.equal(centre.geo?.source, 'page_embed');
  assert.equal(centre.geo?.lat, listing.embeddedGeo.lat);
  assert.equal(centre.geo?.verification, 'unverified');
});

test('archived Google locations use a fresh Place ID lookup with current source corroboration', async (t) => {
  const oldRecord = await resolveCluster([parsed(OLD)], new GeocodeCache({ disabled: true }), { previous: prior(OLD) });
  const archive = archiveDepartedCentres([], [oldRecord], [], '2026-11-22T00:00:00.000Z');
  const returned = parsed(['1201 Brickell Avenue', 'Suite 205', 'Miami', 'Miami Metro', 'Florida', '33131']);
  const historical = findHistoricalCentre(archive, oldRecord.id, [returned]);
  assert.equal(historical?.geo, null);
  assert.equal(historical?.googlePlaceId, 'place-1');
  assert.equal(findHistoricalCentre(archive, oldRecord.id, [parsed(['1300 Brickell Avenue', ...OLD.slice(1)])]), undefined);

  const key = process.env.GOOGLE_MAPS_API_KEY;
  process.env.GOOGLE_MAPS_API_KEY = 'fixture-key';
  t.after(() => { if (key === undefined) delete process.env.GOOGLE_MAPS_API_KEY; else process.env.GOOGLE_MAPS_API_KEY = key; });
  const fetch = t.mock.method(globalThis, 'fetch', async (input: URL) => {
    assert.equal(input.searchParams.get('place_id'), 'place-1');
    assert.equal(input.searchParams.has('address'), false);
    return Response.json({ status: 'OK', results: [{
      place_id: 'place-1',
      geometry: { location: { lat: VERIFIED_PIN.lat, lng: VERIFIED_PIN.lng }, location_type: 'ROOFTOP' },
    }] });
  });
  const cache = new GeocodeCache();
  const resolved = await resolveCluster([returned], cache, { historical });
  assert.equal(resolved.geo?.verification, 'verified');
  assert.equal(resolved.geo?.lat, VERIFIED_PIN.lat);
  assert.equal(resolved.googlePlaceId, 'place-1');
  assert.equal(fetch.mock.callCount(), 1);
});
