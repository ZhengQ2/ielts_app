import assert from 'node:assert/strict';
import test from 'node:test';
import type { Centre, ParsedCentre } from '@ielts-map/core';
import raw from '../../core/data/centres.all.json' with { type: 'json' };
import { planPartialRefresh, prioritizeUnresolvedSlugs } from '../src/refresh-plan.ts';
import { classifySourcePageFailure } from '../src/source-page-failure.ts';

function centre(id: string, mergedSlugs: string[] = []): Centre {
  const result = structuredClone(raw.centres[0]) as unknown as Centre;
  return {
    ...result, id, ieltsOrgSlug: id, mergedSlugs,
    sources: [id, ...mergedSlugs].map((slug) => ({
      ...result.sources[0]!, externalSlug: slug,
    })),
  };
}
const cluster = (...slugs: string[]): ParsedCentre[] => slugs.map((slug) => ({
  ...centre(slug),
  slug,
  url: `https://ielts.org/test-centres/${slug}`,
  embeddedGeo: null,
  fetchedAt: '2026-11-28T00:00:00Z',
}));

test('unfinished pages get first access to the next run without rediscovering removed pages', () => {
  assert.deepEqual(
    prioritizeUnresolvedSlugs(['a', 'b', 'c', 'd'], ['d', 'b', 'removed']),
    ['b', 'd', 'a', 'c'],
  );
});

test('rate-limited centres are retained while other pages continue through resolution', () => {
  const previous = [centre('limited'), centre('healthy')];
  const failure = classifySourcePageFailure('limited', Object.assign(new Error('HTTP 429'), { status: 429 }));
  const result = planPartialRefresh([cluster('healthy'), cluster('new')], previous, [failure]);
  assert.deepEqual(result.clusters, [cluster('healthy'), cluster('new')]);
  assert.deepEqual(result.retained, [previous[0]]);
  assert.equal(result.retained[0]!.lastSeenAt, previous[0]!.lastSeenAt);
  result.retained[0]!.sources[0]!.seenAt = 'modified';
  assert.notEqual(previous[0]!.sources[0]!.seenAt, 'modified');
});

test('partial failures preserve the complete previous merged offering record', () => {
  const previous = centre('academic', ['ukvi']);
  const result = planPartialRefresh([cluster('academic')], [previous], [{ slug: 'ukvi' }]);
  assert.deepEqual(result.clusters, []);
  assert.deepEqual(result.retained, [previous]);
  assert.deepEqual(result.deferredParsedSlugs, ['academic']);
});

test('a dedup merge touching a failed centre defers the connected identities without duplication', () => {
  const previous = [centre('a', ['failed']), centre('b', ['b-ukvi']), centre('c')];
  const result = planPartialRefresh(
    [cluster('b-ukvi', 'c'), cluster('a', 'b'), cluster('unrelated')],
    previous, [{ slug: 'failed' }],
  );
  assert.deepEqual(result.clusters, [cluster('unrelated')]);
  assert.deepEqual(result.retained.map((item) => item.id), ['a', 'b', 'c']);
});

test('a renamed source sharing a retained British Council ID does not publish a duplicate', () => {
  const previous = { ...centre('old-bc-listing'), id: 'bc-1234' };
  const renamed = [{ ...cluster('renamed-bc-listing')[0]!, operator: 'British Council', externalId: '1234' }];
  const result = planPartialRefresh([renamed], [previous], [{ slug: 'old-bc-listing' }]);
  assert.deepEqual(result.retained, [previous]);
  assert.deepEqual(result.clusters, []);
});

test('disappeared pages and explicit 410 removals are not retained as fetch failures', () => {
  const gone = classifySourcePageFailure('gone', Object.assign(new Error('HTTP 410'), { status: 410 }));
  const failures = gone.disposition === 'removed' ? [] : [gone];
  const result = planPartialRefresh([cluster('healthy')], [centre('gone'), centre('absent')], failures);
  assert.deepEqual(result.retained, []);
  assert.deepEqual(result.clusters, [cluster('healthy')]);
});

test('a complete page outage retains existing data without inventing failed new centres', () => {
  const previous = [centre('a'), centre('b')];
  const failures = ['a', 'b', 'new'].map((slug) => ({ slug }));
  assert.deepEqual(planPartialRefresh([], previous, failures).retained, previous);
  // Repeated failures keep the original last-success timestamps unchanged.
  const again = planPartialRefresh([], planPartialRefresh([], previous, failures).retained, failures);
  assert.deepEqual(again.retained, previous);
});

test('a recovered source returns to the normal update path on the next run', () => {
  const result = planPartialRefresh([cluster('recovered')], [centre('recovered')], []);
  assert.deepEqual(result.retained, []);
  assert.deepEqual(result.clusters, [cluster('recovered')]);
});
