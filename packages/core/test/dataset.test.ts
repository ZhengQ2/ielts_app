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
