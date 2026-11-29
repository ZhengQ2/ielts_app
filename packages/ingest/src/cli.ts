#!/usr/bin/env node --experimental-strip-types
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Centre, CentreDataset, DatasetStats, ParsedCentre } from '@ielts-map/core';
import { dedupe } from '@ielts-map/core';
import {
  CENTRE_URL_PREFIX,
  CENTRE_OVERRIDES_FILE,
  DATA_DIR,
  DEFAULT_AMAP_REQUEST_BUDGET,
  DEFAULT_GOOGLE_REQUEST_BUDGET,
  DEFAULT_MAPPLS_REQUEST_BUDGET,
  FETCH_CONCURRENCY,
  PAGE_CACHE_DIR,
  REPORT_DIR,
  REPO_ROOT,
  RESOLVE_CONCURRENCY,
} from './config.ts';
import {
  cooldownIeltsOrgRequests,
  fetchText,
  mapWithConcurrency,
} from './fetcher.ts';
import { readSitemap, unionCentreDiscoverySlugs } from './sitemap.ts';
import { parseCentrePage } from './parse.ts';
import {
  classifySourcePageFailure,
  SourcePageRateLimitGuard,
  type SourcePageFailure,
} from './source-page-failure.ts';
import {
  assertOnlineListingCoverage,
  assertOsrListingCoverage,
  fetchCountryIndex,
  onlineAvailabilityWarnings,
  type OnlineTestAvailability,
} from './country-index.ts';
import {
  archiveDepartedCentres,
  centreSourceSlugs,
  findHistoricalCentre,
  readCentreHistory,
  serializeCentreHistory,
} from './centre-history.ts';
import { GeocodeCache } from './geocode.ts';
import { clusterId, resolveCluster } from './resolve.ts';
import { planPartialRefresh, prioritizeUnresolvedSlugs } from './refresh-plan.ts';
import { applyCentreOverrides, loadCentreOverrides } from './overrides.ts';
import { parseAddress } from './address.ts';
import { localizeCentres } from './localize.ts';
import {
  diffDatasets,
  diffOsrBadges,
  datasetChangeWarnings,
  osrChangeWarnings,
  renderDiff,
  summariseDiff,
  type DatasetDiff,
} from './diff.ts';
import {
  analyseCentreQuality,
  nextQualityState,
  qualityStateChanged,
  renderQualityReport,
  type CentreQualityReport,
  type QualityState,
} from './quality.ts';
import {
  buildQualityBaseline,
  diffQualityBaselines,
  qualityBaselineChanged,
  qualityRegressionWarnings,
  renderQualityDelta,
  type QualityBaseline,
  type QualityDelta,
} from './quality-baseline.ts';
import {
  remediateCentres,
  renderRemediationReport,
  type RemediationReport,
} from './remediate.ts';

interface Options {
  /** ISO code, or 'ALL' to keep every country the master lists. */
  country: string;
  force: boolean;
  limit: number | null;
  /** Skip geocoding and keep only page-embedded coordinates. */
  noGeocode: boolean;
  /** Write a dedup audit file alongside the dataset. */
  audit: boolean;
  /** Ceiling on billable Google requests for this run. */
  googleBudget: number;
  /** Ceiling on billable AMap requests for this run (geocode + POI search). */
  amapBudget: number;
  /** Ceiling on billable Mappls requests for this run (geocode + Place Details). */
  mapplsBudget: number;
  /** Re-resolve locations even for centres whose address has not changed. */
  regeocode: boolean;
  /** Skip fetching IELTS.org's own country listing; use inference alone. */
  noCountryIndex: boolean;
  /** Try Google before Nominatim — for a deliberate one-time backfill. */
  googleFirst: boolean;
  /** Run bounded issue-specific repair attempts before the final analysis. */
  remediate: boolean;
  /** Maximum centres whose location/city evidence may be retried per run. */
  remediationLimit: number;
}

const MAX_TRANSIENT_PAGE_RECOVERIES = 20;
const SOURCE_RECOVERY_COOLDOWN_MS = 30_000;

function parseArgs(argv: string[]): Options {
  const opts: Options = {
    country: 'CA',
    force: false,
    limit: null,
    noGeocode: false,
    audit: true,
    googleBudget: DEFAULT_GOOGLE_REQUEST_BUDGET,
    amapBudget: DEFAULT_AMAP_REQUEST_BUDGET,
    mapplsBudget: DEFAULT_MAPPLS_REQUEST_BUDGET,
    regeocode: false,
    noCountryIndex: false,
    googleFirst: false,
    remediate: true,
    remediationLimit: 100,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--country') opts.country = (argv[++i] ?? 'CA').toUpperCase();
    else if (arg === '--all') opts.country = 'ALL';
    else if (arg === '--force') opts.force = true;
    else if (arg === '--limit') {
      const value = Number(argv[++i]);
      if (!Number.isSafeInteger(value) || value <= 0) {
        console.error('--limit requires a positive integer');
        process.exit(1);
      }
      opts.limit = value;
    }
    else if (arg === '--no-geocode') opts.noGeocode = true;
    else if (arg === '--no-audit') opts.audit = false;
    else if (arg === '--google-budget') {
      opts.googleBudget = parseRequestBudget(arg, argv[++i]);
    }
    else if (arg === '--amap-budget') {
      opts.amapBudget = parseRequestBudget(arg, argv[++i]);
    }
    else if (arg === '--mappls-budget') {
      opts.mapplsBudget = parseRequestBudget(arg, argv[++i]);
    }
    else if (arg === '--regeocode') opts.regeocode = true;
    else if (arg === '--no-country-index') opts.noCountryIndex = true;
    else if (arg === '--google-first') opts.googleFirst = true;
    else if (arg === '--allow-large-diff' || arg === '--allow-quality-regression') {
      console.warn(`${arg} is deprecated. Dataset changes and quality regressions are reported as warnings.`);
    }
    else if (arg === '--no-remediate') opts.remediate = false;
    else if (arg === '--remediation-limit') {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 0) {
        console.error('--remediation-limit requires a non-negative integer');
        process.exit(1);
      }
      opts.remediationLimit = value;
    }
    else if (arg === '--help' || arg === '-h') {
      console.log(HELP);
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}\n`);
      console.log(HELP);
      process.exit(1);
    }
  }
  if (!/^(ALL|[A-Z]{2})$/.test(opts.country)) throw new Error('--country requires ALL or a two-letter country code');
  return opts;
}

function parseRequestBudget(flag: string, raw: string | undefined): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    console.error(`${flag} requires a non-negative integer`);
    process.exit(1);
  }
  return value;
}

const HELP = `ielts-ingest — build the centre dataset from the IELTS.org master

Usage: npm run ingest -- [options]

  --country <ISO>       Country to filter to (default: CA)
  --all                 Keep every country the master lists
  --limit <n>           Only crawl the first n slugs (for a quick smoke run)
  --force               Ignore the HTML cache and refetch every page
  --no-geocode          Page-embedded coordinates only; no geocoder at all
  --google-budget <n>   Max billable Google calls this run (default: 500)
  --amap-budget <n>     Max billable AMap requests this run (default: 300)
  --mappls-budget <n>   Max billable Mappls requests this run (default: 300)
  --regeocode           Re-resolve even unchanged addresses (costs money)
  --google-first        Try Google before Nominatim (fast one-time backfill)
  --no-country-index    Skip IELTS.org's own country listing; infer only
  --no-audit            Don't write the dedup audit file
  --no-remediate        Analyse only; do not attempt location/city repairs
  --remediation-limit n Max centres retried per run (default: 100)
  -h, --help            Show this help

Raw pages are cached in .cache/ (gitignored) so local re-runs are fast and cost
the source nothing; pass --force to see the site as it is now. Geocode results
are cached in data/geocode-cache.json, which IS committed — it is what stops a
scheduled run re-billing every address on a fresh checkout.

Country comes primarily from IELTS.org's own /test-centres?country=<alpha3>
listing (stated fact, not inferred), which is fetched once per run and cached
under .cache/listings/. Address parsing, the booking link's country=, and the
phone's dialling code are the fallback for the rare slug that listing omits.

The run ends by diffing against the committed dataset and only rewrites it when
something a reader would care about moved. Timestamps alone never count.`;

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const started = Date.now();
  const outFile = path.join(DATA_DIR, `centres.${opts.country.toLowerCase()}.json`);
  const auditFile = path.join(
    DATA_DIR,
    `audit.${opts.country.toLowerCase()}.json`,
  );
  const qualityStateFile = path.join(
    DATA_DIR,
    `quality-state.${opts.country.toLowerCase()}.json`,
  );
  const qualityBaselineFile = path.join(
    DATA_DIR,
    `quality-baseline.${opts.country.toLowerCase()}.json`,
  );
  const historyFile = path.join(REPO_ROOT, 'data', 'centre-history.json');
  const history = await readCentreHistory(historyFile);
  const previous = await readPrevious(outFile, opts.country);
  const previousAudit = await readPreviousAudit(auditFile);
  const previousQualityState = await readQualityState(qualityStateFile);
  const previousQualityBaseline = await readQualityBaseline(
    qualityBaselineFile,
    opts.country,
  );
  const warnings: string[] = [];
  let onlineAvailabilityChanged = false;

  console.log(`\n▸ Reading sitemap`);
  const sitemap = await sourceOrWarning('IELTS.org sitemap', warnings, async () => {
    const result = await readSitemap(opts.force);
    if (!result.slugs.length) throw new Error('no centre pages found');
    console.log(`  ${result.slugs.length} unique centre slugs across ${result.pages.length} pages`);
    return result;
  });

  const index = opts.noCountryIndex
    ? null
    : await sourceOrWarning('IELTS.org country listings', warnings, async () => {
      console.log(`\n▸ Reading IELTS.org's own country listing`);
      const result = await fetchCountryIndex(opts.force);
      if (!result.bySlug.size) throw new Error('no centre pages found');
      const { countries, slugs, unmappedCodes } = result.stats;
      const skipped = unmappedCodes.length
        ? ` (${unmappedCodes.length} territory codes skipped: ${unmappedCodes.join(', ')})`
        : '';
      console.log(`  ${countries} countries, ${slugs} centres attributed${skipped}`);
      return result;
    });

  const discovery = unionCentreDiscoverySlugs(
    sitemap?.slugs ?? [],
    index?.bySlug.keys() ?? [],
  );
  let slugs = prioritizeUnresolvedSlugs(
    discovery.slugs,
    previousQualityState?.unresolvedSourceSlugs ?? [],
  );
  if (index) {
    console.log(
      `  crawl union: ${slugs.length} slugs ` +
        `(${discovery.listingOnly.length} listing-only, ` +
        `${discovery.sitemapOnly.length} sitemap-only)`,
    );
  }
  if (opts.limit) {
    slugs = slugs.slice(0, opts.limit);
    console.log(`  limited to ${slugs.length}`);
  }

  console.log(`\n▸ Fetching centre pages (concurrency ${FETCH_CONCURRENCY})`);
  const failures: SourcePageFailure[] = [];
  const removedSourcePages: SourcePageFailure[] = [];
  const parsed: ParsedCentre[] = [];
  const sourceRateLimit = new SourcePageRateLimitGuard();

  const recordSourceFailure = (slug: string, error: unknown): void => {
    const failure = classifySourcePageFailure(slug, error);
    if (failure.disposition === 'removed') removedSourcePages.push(failure);
    else failures.push(failure);
  };

  const fetchCentre = async (slug: string): Promise<ParsedCentre> => {
    sourceRateLimit.assertCanFetch(slug);
    let res;
    try {
      res = await fetchText(`${CENTRE_URL_PREFIX}${slug}`, {
        cacheDir: PAGE_CACHE_DIR,
        force: opts.force,
      });
      sourceRateLimit.recordSuccess();
    } catch (error) {
      sourceRateLimit.recordFailure(error);
      throw error;
    }
    return parseCentrePage(slug, res.body, new Date().toISOString());
  };

  await mapWithConcurrency(
    slugs,
    FETCH_CONCURRENCY,
    async (slug) => {
      try {
        parsed.push(await fetchCentre(slug));
      } catch (err) {
        recordSourceFailure(slug, err);
      }
    },
    (done, total) => {
      if (done % 100 === 0 || done === total) {
        process.stdout.write(`\r  ${done}/${total} pages`);
      }
    },
  );
  process.stdout.write('\n');

  const recoveryCandidates = failures
    .filter((failure) => !sourceRateLimit.paused && failure.disposition === 'retryable')
    .slice(0, MAX_TRANSIENT_PAGE_RECOVERIES);
  if (recoveryCandidates.length) {
    console.log(
      `  cooling down before sequentially retrying ${recoveryCandidates.length} transient failure(s)`,
    );
    cooldownIeltsOrgRequests(SOURCE_RECOVERY_COOLDOWN_MS);
    const attemptedSlugs = new Set(recoveryCandidates.map((failure) => failure.slug));
    const remaining = failures.filter((failure) => !attemptedSlugs.has(failure.slug));
    let recovered = 0;
    for (const failure of recoveryCandidates) {
      try {
        parsed.push(await fetchCentre(failure.slug));
        recovered++;
      } catch (error) {
        const retryFailure = classifySourcePageFailure(failure.slug, error);
        if (retryFailure.disposition === 'removed') removedSourcePages.push(retryFailure);
        else remaining.push(retryFailure);
      }
    }
    failures.splice(0, failures.length, ...remaining);
    console.log(`  recovery pass: ${recovered} recovered, ${failures.length} still failed`);
  }

  console.log(`  parsed ${parsed.length}, failed ${failures.length}`);
  if (sourceRateLimit.paused) {
    warnings.push('IELTS.org rate limits persisted after retries. Remaining pages were deferred.');
  }
  if (failures.length) {
    warnings.push(`${failures.length} centre source page(s) could not be fetched or parsed.`);
    for (const f of failures.slice(0, 10)) console.log(`    ✗ ${f.slug}: ${f.error}`);
    if (failures.length > 10) console.log(`    … and ${failures.length - 10} more`);
  }
  if (removedSourcePages.length) {
    console.log(`  confirmed removed (HTTP 410): ${removedSourcePages.length}`);
    for (const page of removedSourcePages.slice(0, 10)) {
      console.log(`    − ${page.slug}`);
    }
    if (removedSourcePages.length > 10) {
      console.log(`    … and ${removedSourcePages.length - 10} more`);
    }
  }

  if (index) {
    const osrReadable = await sourceOrWarning('One Skill Retake listing data', warnings, () => {
      assertOsrListingCoverage(index.stats.globalOsrSlugs, index.stats.slugs);
      return true;
    });
    // Authoritative when it has an answer — the operator's own filing, not an
    // inference from address, currency or phone. Address parsing, the booking
    // link and the phone prefix remain the fallback for whatever this listing
    // does not cover (a slug added between the two fetches, a naming mismatch).
    let fromIndex = 0;
    let osrCentres = 0;
    let osrOnlySourcePages = 0;
    for (const centre of parsed) {
      const known = index.bySlug.get(centre.slug);
      if (known) {
        // Country is authoritative here. Re-running the address parser with
        // that context enables dedicated country rules while deliberately
        // disabling the old last-line city guess everywhere else.
        centre.address = parseAddress(centre.address.lines, known);
        if (osrReadable) {
          centre.offersOneSkillRetake = index.osrSlugs.has(centre.slug);
          centre.oneSkillRetakeOnly = index.osrOnlySlugs.has(centre.slug);
        }
        if (centre.offersOneSkillRetake) osrCentres++;
        if (centre.oneSkillRetakeOnly) osrOnlySourcePages++;
        fromIndex++;
      }
    }
    console.log(`  ${fromIndex}/${parsed.length} centres matched to a country this way`);
    console.log(`  ${osrCentres}/${parsed.length} source pages marked for One Skill Retake`);
    console.log(`  ${osrOnlySourcePages}/${parsed.length} source pages marked OSR-only before dedup`);

    const onlineAvailabilityFile = path.join(DATA_DIR, 'online-test-availability.json');
    const previousOnlineAvailability = await readOnlineTestAvailability(
      onlineAvailabilityFile,
    );
    const nextOnlineOperators = {
      'British Council': [...index.onlineCountries.get('British Council')!].sort(),
      IDP: [...index.onlineCountries.get('IDP')!].sort(),
    };
    const onlineProblems = [...index.onlineProblems];
    try {
      assertOnlineListingCoverage(index.onlineCountries);
    } catch (error) {
      onlineProblems.push((error as Error).message);
    }
    if (onlineProblems.length) {
      warnings.push(`IELTS Online availability was left as-is. ${onlineProblems.join(' ')}`);
    } else {
      warnings.push(...onlineAvailabilityWarnings(index.onlineCountries, previousOnlineAvailability));
    }
    onlineAvailabilityChanged = onlineProblems.length === 0 && (
      !previousOnlineAvailability ||
      JSON.stringify(previousOnlineAvailability.operators) !== JSON.stringify(nextOnlineOperators)
    );
    if (onlineAvailabilityChanged) {
      const nextOnlineAvailability: OnlineTestAvailability = {
        version: 1,
        source: 'https://ielts.org/test-centres',
        updatedAt: new Date().toISOString().slice(0, 10),
        operators: nextOnlineOperators,
      };
      await fs.writeFile(
        onlineAvailabilityFile,
        `${JSON.stringify(nextOnlineAvailability, null, 2)}\n`,
        'utf8',
      );
      console.log(
        `  Wrote ${path.relative(process.cwd(), onlineAvailabilityFile)} ` +
          `(${nextOnlineOperators['British Council'].length} British Council, ` +
          `${nextOnlineOperators.IDP.length} IDP online markets)`,
      );
    } else if (onlineProblems.length === 0) {
      console.log(
        `  IELTS Online availability unchanged ` +
          `(${nextOnlineOperators['British Council'].length} British Council, ` +
          `${nextOnlineOperators.IDP.length} IDP markets)`,
      );
    }

    // The listing's own dropdown names every country it offers ("Indonesia",
    // not just "ID") — free to keep, since it was already fetched to get the
    // slugs. Persisted once regardless of --country, so a Canada-only run
    // still keeps the UI's country picker readable everywhere it's used.
    const namesFile = path.join(DATA_DIR, 'country-names.json');
    const names = Object.fromEntries([...index.names.entries()].sort());
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(namesFile, `${JSON.stringify(names, null, 2)}\n`, 'utf8');
    console.log(`  Wrote ${path.relative(process.cwd(), namesFile)} (${index.names.size} names)`);
  } else if (previous && !opts.noCountryIndex) {
    // Preserve the authoritative country mapping when only the sitemap works.
    const previousCountry = new Map(previous.centres.flatMap((centre) =>
      centreSourceSlugs(centre).map((slug) => [slug, centre.address.country] as const),
    ));
    for (const centre of parsed) {
      const country = previousCountry.get(centre.slug);
      if (country) centre.address = parseAddress(centre.address.lines, country);
    }
  }

  const global = opts.country === 'ALL';
  console.log(`\n▸ ${global ? 'Keeping every country' : `Filtering to ${opts.country}`}`);
  const inCountry = global ? parsed : parsed.filter((c) => c.address.country === opts.country);
  console.log(`  ${inCountry.length} centres`);
  if (global) {
    const known = inCountry.filter((c) => c.address.country).length;
    console.log(
      `  country identified for ${known}/${inCountry.length} (${Math.round((known / inCountry.length) * 100)}%)`,
    );
  }
  console.log(`\n▸ Deduplicating`);
  const deduped = dedupe(inCountry);
  const { links, pendingLinks } = deduped;
  const attemptedOrRemoved = new Set([...slugs, ...removedSourcePages.map((page) => page.slug)]);
  const discoveryIncomplete = !sitemap || !index || opts.limit !== null;
  const unconfirmedOmissions = discoveryIncomplete || inCountry.length === 0
    ? (previous?.centres ?? [])
      .flatMap(centreSourceSlugs)
      .filter((slug) => inCountry.length === 0 || !attemptedOrRemoved.has(slug))
      .map((slug) => ({ slug }))
    : [];
  const { clusters, retained, deferredParsedSlugs, idCollisions } = planPartialRefresh(
    deduped.clusters, previous?.centres ?? [], [...failures, ...unconfirmedOmissions],
  );
  const retainedIds = new Set(retained.map((centre) => centre.id));
  if (idCollisions.length) {
    const ids = idCollisions.map(({ id }) => id).join(', ');
    warnings.push(`${idCollisions.length} centre ID collision(s) deferred updates for: ${ids}.`);
  }
  if (clusters.length === 0 && retained.length === 0) {
    throw new Error(
      `No usable centre records for ${opts.country} and no previous dataset to keep. ${warnings.join(' ')}`,
    );
  }
  console.log(
    `  ${inCountry.length} pages → ${clusters.length} centres ` +
      `(${links.length} automatic merges, ${pendingLinks.length} pending proposals)`,
  );
  const byReason = new Map<string, number>();
  for (const l of links) byReason.set(l.reason, (byReason.get(l.reason) ?? 0) + 1);
  for (const [reason, n] of byReason) console.log(`    ${reason}: ${n}`);
  if (retained.length) {
    warnings.push(`${retained.length} centre(s) kept their previous records because they could not be safely refreshed.`);
  }

  // Keyed by centre id so an already-resolved address needs no lookup at all.
  const priorById = new Map((previous?.centres ?? []).map((c) => [c.id, c]));

  console.log(`\n▸ Resolving locations${opts.noGeocode ? ' (embedded only)' : ''}`);
  const cache = new GeocodeCache({
    disabled: opts.noGeocode,
    googleBudget: opts.googleBudget,
    amapBudget: opts.amapBudget,
    mapplsBudget: opts.mapplsBudget,
  });
  await cache.load();
  const embedded = clusters.filter((c) => c.some((p) => p.embeddedGeo)).length;
  console.log(
    `  ${embedded} from page embeds, ${clusters.length - embedded} may need lookup` +
      (opts.regeocode ? ' (forced re-geocode)' : '') +
      (opts.googleFirst ? ' (Google first)' : '') +
      `; Google budget ${opts.googleBudget}, AMap budget ${opts.amapBudget}, Mappls budget ${opts.mapplsBudget}`,
  );

  // Concurrent, not sequential: resolving one centre at a time made per-call
  // network latency (Google measured ~0.9s round-trip) additive across the
  // whole run. mapWithConcurrency preserves output order despite the
  // out-of-order completion, and cache/budget state stays correct under this
  // (see RESOLVE_CONCURRENCY's doc).
  const refreshedCentres = await mapWithConcurrency(
    clusters,
    RESOLVE_CONCURRENCY,
    (cluster) => {
      const id = clusterId(cluster);
      return resolveCluster(cluster, cache, {
        previous: priorById.get(id),
        historical: findHistoricalCentre(history, id, cluster),
        regeocode: opts.regeocode,
        preferGoogle: opts.googleFirst,
        reuseLegacyPrior: opts.noGeocode,
      });
    },
    (done, total) => {
      if (done % 25 === 0 || done === total) {
        process.stdout.write(`\r  ${done}/${total} resolved`);
      }
    },
  );
  process.stdout.write('\n');
  await cache.save();
  const centres = [...refreshedCentres, ...retained];

  console.log(`\n▸ Applying reviewed corrections`);
  const overrides = await loadCentreOverrides(CENTRE_OVERRIDES_FILE);
  const overrideResult = applyCentreOverrides(centres, overrides);
  console.log(`  ${overrideResult.applied.length} applied`);
  for (const id of overrideResult.missing) {
    if (opts.country === 'ALL') warnings.push(`Reviewed correction target absent from this refresh: ${id}.`);
  }

  const generatedAt = new Date().toISOString();
  const previousParseFailures =
    previousQualityState?.unresolvedSourceSlugs.map((slug) => ({
      slug,
      error: 'unresolved in a previous run',
    })) ??
    previousAudit?.parseFailures ??
    [];
  const qualityOptions = {
    previous,
    pendingLinks,
    parseFailures: failures,
    previousParseFailures,
    generatedAt,
    country: opts.country,
  };

  console.log(`\n▸ Analysing repair candidates`);
  const beforeRemediation = analyseCentreQuality(centres, qualityOptions);
  const remediation = await remediateCentres(centres, {
    analyses: beforeRemediation.analyses.filter((analysis) => !retainedIds.has(analysis.id)),
    clusters,
    cache,
    pendingLinks,
    parseFailures: failures,
    previousUnresolvedSlugs:
      previousQualityState?.unresolvedSourceSlugs ?? [],
    limit: opts.remediationLimit,
    enabled: opts.remediate && !opts.noGeocode && opts.remediationLimit > 0,
  });
  await cache.save();
  console.log(
    `  ${remediation.candidates} eligible; ${remediation.attempted} attempted, ` +
      `${remediation.accepted} accepted, ${remediation.unchanged} unchanged, ` +
      `${remediation.rejected} rejected`,
  );

  // Localizations depend on the final accepted coordinate. Running this after
  // remediation avoids retaining or generating local text for a rejected pin.
  if (!opts.noGeocode) {
    console.log(`\n▸ Adding local-language matching evidence`);
    const localization = await localizeCentres(refreshedCentres, {
      providerContext: cache,
      onProgress(done, total) {
        if (done % 25 === 0 || done === total) {
          process.stdout.write(`\r  ${done}/${total} checked`);
        }
      },
    });
    process.stdout.write('\n');
    console.log(
      `  ${localization.updated} added, ${localization.alreadyLocalized} retained, ` +
        `${localization.skippedCoarse} coarse skipped, ` +
        `${localization.unmatched} uncorroborated, ` +
        `${localization.skippedNoKey} no-key skipped, ` +
        `${localization.skippedBudget} over-budget skipped, ${localization.failed} failed`,
    );
    if (localization.failed) warnings.push(`${localization.failed} local-language location lookup(s) failed.`);
  }
  for (const [provider, count] of [...cache.stats.providerFailures].sort()) {
    warnings.push(`${count} ${provider} geocoding lookup(s) failed. Available location evidence was used.`);
  }
  if (cache.stats.budgetSkips) warnings.push(`${cache.stats.budgetSkips} geocoding lookup(s) exceeded the run budget.`);
  console.log(
    `  provider use: ${cache.stats.googleCalls} Google address, ` +
      `${cache.stats.placesCalls} Google Places, ${cache.stats.nominatimCalls} Nominatim, ` +
      `${cache.stats.amapCalls} AMap requests, ${cache.stats.mapplsCalls} Mappls requests, ` +
      `${cache.stats.cacheHits} cached` +
      (cache.stats.budgetSkips ? `, ${cache.stats.budgetSkips} skipped over budget` : ''),
  );

  console.log(`\n▸ Running final automated quality analysis`);
  const quality = analyseCentreQuality(centres, qualityOptions);
  const nextQualityBaseline = buildQualityBaseline(
    quality.analyses,
    quality.report,
  );
  const qualityTrend = diffQualityBaselines(
    previousQualityBaseline,
    nextQualityBaseline,
    quality.analyses,
  );
  const baselineChanged = qualityBaselineChanged(
    previousQualityBaseline,
    nextQualityBaseline,
  );
  const qualityWarnings = qualityRegressionWarnings(
    previousQualityBaseline,
    qualityTrend,
  );
  const qualityFile = path.join(
    REPORT_DIR,
    `centre-quality.${opts.country.toLowerCase()}.json`,
  );
  console.log(`  ${quality.report.summary.centresAnalysed} centres checked`);
  console.log(
    `  new: ${quality.report.summary.readyNewCentres} ready, ` +
      `${quality.report.summary.newCentresNeedingReview} with warnings, ` +
      `${quality.report.summary.quarantinedNewCentres} quarantined/unresolved`,
  );
  console.log(
    `  trend: ${qualityTrend.summary.newIssues} new existing-centre issue(s), ` +
      `${qualityTrend.summary.resolvedIssues} resolved`,
  );
  console.log(`  report: ${path.relative(REPO_ROOT, qualityFile)}`);

  centres.sort((a, b) => a.name.localeCompare(b.name));

  // `firstSeenAt` means what it says: carry it forward rather than stamping
  // "now" on every run, which would make the freshness signal meaningless.
  const firstSeen = new Map((previous?.centres ?? []).map((c) => [c.id, c.firstSeenAt]));
  for (const centre of centres) {
    const original = firstSeen.get(centre.id);
    if (original) centre.firstSeenAt = original;
  }

  const stats = buildStats(
    sitemap?.slugs.length ?? 0,
    index ? discovery.slugs.length : undefined,
    parsed.length,
    inCountry.length,
    centres,
  );
  if (global && stats.publishable === 0) {
    throw new Error('The worldwide refresh produced no publishable centre records.');
  }
  if (new Set(centres.map((centre) => centre.id)).size !== centres.length) {
    throw new Error('The refresh produced duplicate centre IDs.');
  }
  const dataset: CentreDataset = {
    version: 3,
    country: opts.country,
    generatedAt,
    stats,
    centres,
  };

  console.log(`\n▸ Comparing against the committed dataset`);
  const diff = diffDatasets(previous, dataset);
  console.log(`  ${summariseDiff(diff)} (${diff.unchanged} unchanged)`);
  for (const c of diff.added.slice(0, 15)) console.log(`    + ${c.name}`);
  for (const c of diff.removed.slice(0, 15)) console.log(`    - ${c.name}`);
  for (const c of diff.changed.slice(0, 15)) console.log(`    ~ ${c.name} (${c.fields.join(', ')})`);

  const osrChanges = diffOsrBadges(previous, dataset);
  const nextHistory = archiveDepartedCentres(history, previous?.centres ?? [], centres, generatedAt);
  const historyChanged = nextHistory.length !== history.length ||
    nextHistory.some((entry, i) => entry !== history[i]);
  warnings.push(
    ...datasetChangeWarnings(diff, previous?.centres.length ?? 0),
    ...osrChangeWarnings(osrChanges),
    ...qualityWarnings,
  );
  const { quarantinedNewCentres, newCentresNeedingReview } = quality.report.summary;
  const regressions = qualityTrend.newIssues.filter((issue) => issue.severity !== 'info').length;
  if (quarantinedNewCentres) warnings.push(`${quarantinedNewCentres} new centre source(s) were quarantined or unresolved.`);
  if (newCentresNeedingReview) warnings.push(`${newCentresNeedingReview} publishable new centre(s) have quality warnings.`);
  if (regressions) warnings.push(`${regressions} new quality issue(s) appeared on existing centres.`);

  const qualityArtifact = {
    ...quality.report,
    warnings,
    osrChanges,
    sourceRefresh: {
      retainedCentres: retained.map(({ id, name, lastSeenAt }) => ({ id, name, lastSeenAt })),
      deferredParsedSlugs,
      idCollisions,
    },
    remediation,
    trend: qualityTrend,
    qualityRegressionWarnings: qualityWarnings,
  };
  await fs.mkdir(REPORT_DIR, { recursive: true });
  await fs.writeFile(qualityFile, `${JSON.stringify(qualityArtifact, null, 2)}\n`, 'utf8');

  for (const warning of warnings) {
    console.warn(process.env.GITHUB_ACTIONS === 'true'
      ? `::warning::${warning.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')}`
      : `Warning: ${warning}`);
  }
  const nextState = nextQualityState(quality.report, previousQualityState);
  if (nextState && previousQualityState && discoveryIncomplete) {
    const notRevisited = previousQualityState.unresolvedSourceSlugs.filter((slug) => !attemptedOrRemoved.has(slug));
    nextState.unresolvedSourceSlugs = [...new Set([...nextState.unresolvedSourceSlugs, ...notRevisited])].sort();
  }
  const discoveryStateChanged = qualityStateChanged(
    previousQualityState,
    nextState,
  );

  await reportToCi(
    diff,
    quality.report,
    warnings,
    { discoveryStateChanged, baselineChanged, onlineAvailabilityChanged, historyChanged },
    qualityTrend,
    remediation,
    retained,
  );

  if (historyChanged) {
    // Save departing rows before the active write so an interrupted local run
    // can retry without losing historical locations.
    const temporary = `${historyFile}.${process.pid}.tmp`;
    await fs.mkdir(path.dirname(historyFile), { recursive: true });
    await fs.writeFile(temporary, serializeCentreHistory(nextHistory), 'utf8');
    await fs.rename(temporary, historyFile);
    console.log(`▸ Wrote ${path.relative(REPO_ROOT, historyFile)} (${nextHistory.length} historical locations)`);
  }
  if (discoveryStateChanged && nextState) {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(
      qualityStateFile,
      `${JSON.stringify(nextState, null, 2)}\n`,
      'utf8',
    );
    console.log(
      `▸ Wrote ${path.relative(process.cwd(), qualityStateFile)} (discovery memory)`,
    );
  }
  // Writing an unchanged dataset would still churn `generatedAt` and every
  // `lastSeenAt`, producing a commit a night that says nothing. Skip it, so
  // `generatedAt` reads as "when the data last actually moved".
  if (!diff.meaningful && previous) {
    if (baselineChanged) {
      await writeQualityBaseline(qualityBaselineFile, nextQualityBaseline);
    }
    console.log(`\n▸ No meaningful change — leaving ${path.basename(outFile)} untouched`);
    printSummary(stats);
    console.log(`\nDone in ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
    return;
  }

  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(outFile, `${JSON.stringify(dataset, null, 2)}\n`, 'utf8');
  console.log(`\n▸ Wrote ${path.relative(process.cwd(), outFile)}`);

  if (opts.audit) {
    await fs.writeFile(
      auditFile,
      `${JSON.stringify(
        {
          generatedAt: dataset.generatedAt,
          quality: {
            ...quality.report,
            remediation,
            trend: qualityTrend,
          },
          pendingMerges: pendingLinks,
          parseFailures: failures,
          ungeocoded: centres.filter((c) => !c.geo).map((c) => ({ id: c.id, name: c.name })),
          unverifiedLocations: centres
            .filter((c) => c.geo && c.geo.verification !== 'verified')
            .map((c) => ({
              id: c.id,
              name: c.name,
              verification: c.geo!.verification,
              evidencePaths: c.geo!.evidencePaths,
              agreementKm: c.geo!.agreementKm,
            })),
          unparsedPrices: centres.flatMap((centre) =>
            centre.offerings
              .filter((offering) => offering.priceParseStatus === 'unparsed')
              .map((offering) => ({
                id: centre.id,
                name: centre.name,
                offering: offering.label,
                priceText: offering.priceText,
              })),
          ),
          legacyCities: centres
            .filter((centre) => centre.address.citySource === 'legacy')
            .map((centre) => ({
              id: centre.id,
              name: centre.name,
              city: centre.address.city,
              country: centre.address.country,
            })),
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    console.log(`▸ Wrote ${path.relative(process.cwd(), auditFile)}`);
  }
  if (baselineChanged) {
    // Keep the baseline behind the dataset write. If a write ever fails, a
    // stale baseline creates a visible delta next run; a baseline describing
    // data that was never committed could hide one.
    await writeQualityBaseline(qualityBaselineFile, nextQualityBaseline);
  }

  printSummary(stats);
  console.log(`\nDone in ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
}

async function sourceOrWarning<T>(label: string, warnings: string[], read: () => T | Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    warnings.push(`${label} was unavailable. ${(error as Error).message}`);
    return null;
  }
}

async function readPrevious(file: string, country: string): Promise<CentreDataset | null> {
  const raw = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (raw === null) return null;
  const dataset = JSON.parse(raw) as CentreDataset;
  if (dataset.country !== country || !Array.isArray(dataset.centres)) {
    throw new Error(`Invalid centre dataset: ${file}`);
  }
  return dataset;
}

async function readPreviousAudit(
  file: string,
): Promise<{ parseFailures?: { slug: string; error: string }[] } | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as {
      parseFailures?: { slug: string; error: string }[];
    };
  } catch {
    return null;
  }
}

async function readQualityState(file: string): Promise<QualityState | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as QualityState;
    if (
      parsed.version !== 1 ||
      !Array.isArray(parsed.unresolvedSourceSlugs)
    ) {
      return null;
    }
    return {
      version: 1,
      unresolvedSourceSlugs: [...new Set(parsed.unresolvedSourceSlugs)].sort(),
    };
  } catch {
    return null;
  }
}

async function readOnlineTestAvailability(
  file: string,
): Promise<OnlineTestAvailability | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as OnlineTestAvailability;
    if (
      parsed.version !== 1 ||
      parsed.source !== 'https://ielts.org/test-centres' ||
      !Array.isArray(parsed.operators?.['British Council']) ||
      !Array.isArray(parsed.operators?.IDP)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function readQualityBaseline(
  file: string,
  country: string,
): Promise<QualityBaseline | null> {
  try {
    const parsed = JSON.parse(
      await fs.readFile(file, 'utf8'),
    ) as QualityBaseline;
    if (
      parsed.version !== 1 ||
      parsed.country !== country ||
      !Number.isInteger(parsed.centreCount) ||
      !Array.isArray(parsed.affected) ||
      !Array.isArray(parsed.unresolvedSourceSlugs) ||
      !parsed.byCountry ||
      typeof parsed.byCountry !== 'object'
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function writeQualityBaseline(
  file: string,
  baseline: QualityBaseline,
): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
  console.log(
    `▸ Wrote ${path.relative(process.cwd(), file)} (quality baseline)`,
  );
}

/**
 * Hand the result to GitHub Actions when running there: `changed` gates the
 * commit step, `summary` becomes the commit subject, and the detail lands on
 * the job summary page. Outside CI these variables are unset and this is a
 * no-op.
 */
async function reportToCi(
  diff: DatasetDiff,
  quality: CentreQualityReport,
  warnings: string[],
  changes: {
    discoveryStateChanged: boolean;
    baselineChanged: boolean;
    onlineAvailabilityChanged: boolean;
    historyChanged: boolean;
  },
  qualityTrend: QualityDelta,
  remediation: RemediationReport,
  retained: Centre[],
): Promise<void> {
  const { GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  const { discoveryStateChanged, baselineChanged, onlineAvailabilityChanged, historyChanged } = changes;

  if (GITHUB_OUTPUT) {
    const summary = [
      diff.meaningful && summariseDiff(diff),
      discoveryStateChanged && 'Quality discovery state updated',
      baselineChanged && 'Quality baseline updated',
      onlineAvailabilityChanged && 'IELTS Online availability updated',
      historyChanged && 'Centre history updated',
    ].find((message) => message !== false);
    await fs.appendFile(
      GITHUB_OUTPUT,
      [
        `changed=${summary !== undefined}`,
        `summary=${summary ?? summariseDiff(diff)}`,
        `warnings=${JSON.stringify(warnings)}`,
        `remediations_accepted=${remediation.accepted}`,
        '',
      ].join('\n'),
      'utf8',
    );
  }

  if (GITHUB_STEP_SUMMARY) {
    const warningSummary = warnings.length
      ? `\n\n## Refresh warnings\n\n${warnings.map((warning) => `- ${warning}`).join('\n')}\n`
      : '';
    await fs.appendFile(
      GITHUB_STEP_SUMMARY,
      `## Centre refresh — ${summariseDiff(diff)}\n\n${renderDiff(diff)}\n\n` +
        `${renderQualityReport(quality)}\n\n${renderRemediationReport(remediation)}\n\n` +
        `${renderQualityDelta(qualityTrend)}${warningSummary}` +
        (retained.length
          ? `\n## Centres kept from the previous dataset (${retained.length})\n\n` +
            'Other centres can update. These records keep their last successful refresh dates and are retried next run.\n\n' +
            retained.slice(0, 50).map((centre) => `- \`${centre.id}\` — last refreshed ${centre.lastSeenAt}`).join('\n') + '\n'
          : ''),
      'utf8',
    );
  }
}

function buildStats(
  sitemapSlugs: number,
  discoveredSlugs: number | undefined,
  pagesParsed: number,
  matchedCountry: number,
  centres: Centre[],
): DatasetStats {
  const byOperator: Record<string, number> = {};
  const byGeoPrecision: Record<string, number> = {};
  for (const c of centres) {
    byOperator[c.operator] = (byOperator[c.operator] ?? 0) + 1;
    const key = c.geo?.precision ?? 'none';
    byGeoPrecision[key] = (byGeoPrecision[key] ?? 0) + 1;
  }
  return {
    sitemapSlugs,
    ...(discoveredSlugs === undefined ? {} : { discoveredSlugs }),
    pagesParsed,
    matchedCountry,
    afterDedup: centres.length,
    publishable: centres.filter((c) => c.isPublishable).length,
    byOperator,
    byGeoPrecision,
    ungeocoded: centres.filter((c) => !c.geo).length,
  };
}

function printSummary(s: DatasetStats): void {
  console.log(`\n  sitemap slugs   ${s.sitemapSlugs}`);
  console.log(`  discovered slugs ${s.discoveredSlugs ?? s.sitemapSlugs}`);
  console.log(`  pages parsed    ${s.pagesParsed}`);
  console.log(`  in country      ${s.matchedCountry}`);
  console.log(`  after dedup     ${s.afterDedup}`);
  console.log(`  publishable     ${s.publishable}`);
  console.log(`  by operator     ${JSON.stringify(s.byOperator)}`);
  console.log(`  by geo precision ${JSON.stringify(s.byGeoPrecision)}`);
}

main().catch((err) => {
  console.error(`\n✗ ${(err as Error).stack ?? err}`);
  process.exit(1);
});
