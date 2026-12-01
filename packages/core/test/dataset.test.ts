import assert from 'node:assert/strict';
import test from 'node:test';
import committed from '../data/centres.all.json' with { type: 'json' };
import futureOpenings from '../data/future-openings.json' with { type: 'json' };
import {
  centres,
  dataset,
  futureOpeningCount,
  getCentreById,
  getCentreBySlug,
} from '../src/dataset.ts';
import { parsePublishedPrice, summarizePublishedPrices } from '../src/price.ts';
import { priceFilterRange } from '../src/query.ts';
import type { CentreDataset } from '../src/types.ts';

test('operator-declared future openings remain visible with an explicit warning marker', () => {
  // A refresh can remove a source listing before its curated annotation is
  // retired. Only records still in the dataset should appear in the directory.
  const futureLocationIds = Object.keys(futureOpenings.records).filter((id) =>
    committed.centres.some((centre) => centre.id === id),
  );
  assert.equal(futureOpeningCount, futureLocationIds.length);
  assert.equal(dataset.centres, centres);
  assert.deepEqual(
    centres
      .filter((centre) => centre.futureOpening !== undefined)
      .map((centre) => centre.id)
      .sort(),
    [...futureLocationIds].sort(),
  );

  for (const id of futureLocationIds) {
    const centre = getCentreById(id);
    assert.ok(centre);
    assert.equal(getCentreBySlug(id), centre);
    assert.equal(centre.isPublishable, false);
    assert.equal(centre.futureOpening?.source, 'ielts_usa_network');
    assert.match(centre.bookingUrl ?? '', /^https:\/\/go\.ieltsusa\.org\//);
  }
});

test('committed dataset derived prices match parsePublishedPrice and yield reasonable slider ranges', () => {
  const committedDataset = committed as unknown as CentreDataset;
  for (const centre of committedDataset.centres) {
    for (const offering of centre.offerings) {
      const expected = parsePublishedPrice(offering.priceText);
      assert.equal(
        offering.parsedPrice,
        expected.parsedPrice,
        `${centre.id}: ${offering.priceText} parsed as ${offering.parsedPrice}, expected ${expected.parsedPrice}`,
      );
      assert.equal(offering.parsedCurrency, expected.parsedCurrency);
      assert.equal(offering.priceParseStatus, expected.priceParseStatus);
    }
    const summary = summarizePublishedPrices(centre.offerings);
    assert.equal(centre.parsedPriceFrom, summary.parsedPriceFrom, centre.id);
    assert.equal(centre.parsedCurrency, summary.parsedCurrency, centre.id);
    assert.equal(centre.priceFromText, summary.priceFromText, centre.id);
  }

  const canadaRange = priceFilterRange(centres, {
    country: 'CA',
    testModules: ['academic', 'general_training', 'other'],
    testCategories: ['standard', 'ukvi_selt'],
  });
  assert.ok(canadaRange);
  assert.equal(canadaRange.currency, 'CAD');
  assert.ok(canadaRange.min >= 250 && canadaRange.min <= 400);
  assert.ok(canadaRange.max >= canadaRange.rawMax && canadaRange.max <= 600);
  assert.equal((canadaRange.max - canadaRange.min) % canadaRange.step, 0);
});
