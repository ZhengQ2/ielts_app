import type { Centre, ParsedCentre } from '@ielts-map/core';

/** Retry unfinished pages first so recurring quotas cannot starve the tail. */
export function prioritizeUnresolvedSlugs(slugs: string[], unresolved: string[]): string[] {
  const pending = new Set(unresolved);
  return [...slugs.filter((slug) => pending.has(slug)), ...slugs.filter((slug) => !pending.has(slug))];
}

/**
 * A failed source is not evidence of removal. Hold its entire previous centre
 * (including merged offering pages) while independently refreshing other centres.
 * If a new dedup cluster joins a held centre to another identity, defer that
 * whole connected group rather than publishing duplicate or partial offerings.
 */
export function planPartialRefresh(
  clusters: ParsedCentre[][],
  previous: Centre[],
  failures: { slug: string }[],
): { clusters: ParsedCentre[][]; retained: Centre[]; deferredParsedSlugs: string[] } {
  const heldSlugs = new Set(failures.map((failure) => failure.slug));
  const priorSlugs = previous.map((centre) => [
    centre.ieltsOrgSlug,
    ...centre.mergedSlugs,
    ...centre.sources.map((source) => source.externalSlug),
  ]);
  const groups = [...priorSlugs, ...clusters.map((cluster) => cluster.map((page) => page.slug))];
  let expanded: boolean;
  do {
    expanded = false;
    for (const slugs of groups) {
      if (!slugs.some((slug) => heldSlugs.has(slug))) continue;
      for (const slug of slugs) {
        if (heldSlugs.has(slug)) continue;
        heldSlugs.add(slug);
        expanded = true;
      }
    }
  } while (expanded);

  return {
    clusters: clusters.filter((cluster) => !cluster.some((page) => heldSlugs.has(page.slug))),
    // Later overrides/quality checks mutate records; never mutate the baseline.
    retained: previous
      .filter((_, index) => priorSlugs[index]!.some((slug) => heldSlugs.has(slug)))
      .map((centre) => structuredClone(centre)),
    deferredParsedSlugs: clusters.flatMap((cluster) =>
      cluster.filter((page) => heldSlugs.has(page.slug)).map((page) => page.slug),
    ).sort(),
  };
}
