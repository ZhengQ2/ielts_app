import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Centre, Geo, ParsedCentre } from '@ielts-map/core';
import { parseAddress } from '../src/address.ts';
import { GeocodeCache } from '../src/geocode.ts';
import { resolveCluster } from '../src/resolve.ts';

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
