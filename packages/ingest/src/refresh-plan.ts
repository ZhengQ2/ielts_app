import type { Centre, ParsedCentre } from '@ielts-map/core';
import { centreSourceSlugs } from './centre-history.ts';
import { clusterId } from './resolve.ts';

/** Retry unfinished pages first so recurring quotas cannot starve the tail. */
export function prioritizeUnresolvedSlugs(slugs: string[], unresolved: string[]): string[] {
  const pending = new Set(unresolved);
  return [...slugs.filter((slug) => pending.has(slug)), ...slugs.filter((slug) => !pending.has(slug))];
}

/**
 * A failed source is not evidence of removal. Hold its entire previous centre
 * (including merged offering pages) while independently refreshing other centres.
 * Defer clusters with colliding IDs and any identities connected to a held
 * centre so the rest of the dataset can still refresh.
 */
export function planPartialRefresh(
  clusters: ParsedCentre[][],
  previous: Centre[],
  failures: { slug: string }[],
): {
  clusters: ParsedCentre[][];
  retained: Centre[];
  deferredParsedSlugs: string[];
  idCollisions: { id: string; slugs: string[] }[];
} {
  const heldSlugs = new Set(failures.map((failure) => failure.slug));
  const priorSlugs = previous.map(centreSourceSlugs);
  const slugsById = new Map(previous.map((centre, i) => [centre.id, priorSlugs[i]!]));
  const groups = [...priorSlugs];
  const currentGroupsById = new Map<string, string[][]>();
  for (const cluster of clusters) {
    const id = clusterId(cluster);
    const slugs = cluster.map((page) => page.slug);
    groups.push([...slugs, ...(slugsById.get(id) ?? [])]);
    const currentGroups = currentGroupsById.get(id) ?? [];
    currentGroups.push(slugs);
    currentGroupsById.set(id, currentGroups);
  }
  const idCollisions: { id: string; slugs: string[] }[] = [];
  for (const [id, currentGroups] of currentGroupsById) {
    if (currentGroups.length < 2) continue;
    const slugs = currentGroups.flat().sort();
    idCollisions.push({ id, slugs });
    for (const slug of slugs) heldSlugs.add(slug);
  }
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
    idCollisions: idCollisions.sort((a, b) => a.id.localeCompare(b.id)),
  };
}
