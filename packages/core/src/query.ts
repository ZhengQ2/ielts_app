import type {
  Centre,
  OfferingDeliveryMode,
  Operator,
  TestCategory,
  TestFormat,
  TestKind,
  TestModule,
  TestOffering,
} from './types.ts';
import { haversineKm, isPinnable } from './geo.ts';
import { normaliseText } from './text.ts';
import { offeringCategory, offeringModule } from './offerings.ts';
import { summarizePublishedPrices } from './price.ts';
import { isDirectoryVisible } from './publication.ts';
import { countryName } from './country-names.ts';

/**
 * Filtering and sorting for the directory. Lives in core, not in the web app,
 * so the mobile client gets identical list behaviour for free.
 */

export interface CentreFilter {
  /** Free text over name, city and address. */
  q?: string;
  city?: string;
  /** ISO 3166-1 alpha-2. */
  country?: string;
  operators?: Operator[];
  formats?: TestFormat[];
  /**
   * OR within each offering dimension, AND across dimensions. One actual
   * offering must satisfy module + category + delivery — a centre with
   * standard Academic-on-computer and UKVI GT-on-paper must not match
   * Academic + UKVI/SELT + paper.
   * An explicitly empty array matches nothing.
   */
  testModules?: TestModule[];
  testCategories?: TestCategory[];
  /** @deprecated Use `testModules` and `testCategories`. */
  testKinds?: TestKind[];
  deliveryModes?: OfferingDeliveryMode[];
  /** Only centres an official source lists for One Skill Retake. */
  oneSkillRetake?: boolean;
  maxPrice?: number;
  /** Include centres that do not meet the listing publication rule. */
  includeUnpublishable?: boolean;
  /** When set, results can be sorted and limited by distance from here. */
  near?: { lat: number; lng: number };
  withinKm?: number;
}

export type SortKey = 'name' | 'price' | 'distance' | 'city';

/** A map viewport in WGS-84 degrees. */
export interface GeoBounds {
  north: number;
  south: number;
  east: number;
  west: number;
}

export interface CentreWithDistance extends Centre {
  /** Populated only when `filter.near` is supplied and the centre has coords. */
  distanceKm?: number;
}

const WRITING_ON_PAPER = /writing\s+on\s+paper/i;
const ALL_DELIVERY_MODES: OfferingDeliveryMode[] = [
  'computer_delivered',
  'paper_based',
  'writing_on_paper',
];

/** Normalize source format + label into the choices exposed by the directory. */
export function offeringDeliveryMode(
  offering: Pick<
    TestOffering,
    'kind' | 'label' | 'format' | 'module' | 'category'
  >,
): OfferingDeliveryMode | null {
  // IELTS.org publishes no delivery icon for Life Skills. Those rows carry a
  // legacy computer fallback in stored data, but the UI must not present that
  // fallback as source-confirmed delivery information.
  if (offeringModule(offering) === 'life_skills') return null;
  if (WRITING_ON_PAPER.test(offering.label)) return 'writing_on_paper';
  return offering.format;
}

export function deliveryModesIn(
  offerings: readonly Pick<
    TestOffering,
    'kind' | 'label' | 'format' | 'module' | 'category'
  >[],
): OfferingDeliveryMode[] {
  const present = new Set(offerings.map(offeringDeliveryMode));
  return ([
    'computer_delivered',
    'writing_on_paper',
    'paper_based',
  ] as OfferingDeliveryMode[]).filter((mode) => present.has(mode));
}

/**
 * Whether a coordinate is inside a map viewport.
 *
 * The longitude branch handles viewports that cross the antimeridian, where
 * west is numerically greater than east (for example 170°E to 170°W).
 */
export function geoWithinBounds(
  point: { lat: number; lng: number },
  bounds: GeoBounds,
): boolean {
  if (point.lat < bounds.south || point.lat > bounds.north) return false;
  if (bounds.east - bounds.west >= 360) return true;

  const lng = normaliseLongitude(point.lng);
  const west = normaliseLongitude(bounds.west);
  const east = normaliseLongitude(bounds.east);
  return west <= east ? lng >= west && lng <= east : lng >= west || lng <= east;
}

function normaliseLongitude(value: number): number {
  return ((value + 180) % 360 + 360) % 360 - 180;
}

export function filterCentres(
  centres: Centre[],
  filter: CentreFilter = {},
): CentreWithDistance[] {
  const q = filter.q ? normaliseText(filter.q) : '';
  const operators = filter.operators?.length ? new Set(filter.operators) : null;
  const formats = filter.formats?.length ? new Set(filter.formats) : null;
  const testKinds =
    filter.testKinds === undefined ? null : new Set(filter.testKinds);
  const testModules =
    filter.testModules === undefined ? null : new Set(filter.testModules);
  const testCategories =
    filter.testCategories === undefined
      ? null
      : new Set(filter.testCategories);
  const deliveryModes =
    filter.deliveryModes === undefined ? null : new Set(filter.deliveryModes);
  const deliveryIsUnrestricted =
    deliveryModes === null ||
    ALL_DELIVERY_MODES.every((mode) => deliveryModes.has(mode));
  const offeringFilterActive =
    testKinds !== null ||
    testModules !== null ||
    testCategories !== null ||
    deliveryModes !== null;
  const city = filter.city ? normaliseText(filter.city) : '';
  const country = filter.country?.toUpperCase();

  const out: CentreWithDistance[] = [];

  for (const c of centres) {
    if (!filter.includeUnpublishable && !isDirectoryVisible(c)) continue;
    if (country && c.address.country?.toUpperCase() !== country) continue;
    if (operators && !operators.has(c.operator)) continue;
    if (formats && !c.formats.some((f) => formats.has(f))) continue;
    if (filter.oneSkillRetake && !c.offersOneSkillRetake) continue;
    if (city && normaliseText(c.address.city ?? '') !== city) continue;

    // An official source can list a venue specifically for OSR without publishing a
    // full Academic/GT offering there. It should participate only in an
    // explicit OSR search; the ordinary module/delivery defaults must not
    // silently erase it once that feature is selected.
    const osrOnlyMatch = Boolean(
      filter.oneSkillRetake && c.oneSkillRetakeOnly,
    );

    const matchingOfferings = offeringFilterActive && !osrOnlyMatch
      ? c.offerings.filter((offering) => {
          if (testKinds && !testKinds.has(offering.kind)) return false;
          if (testModules && !testModules.has(offeringModule(offering))) {
            return false;
          }
          if (
            testCategories &&
            !testCategories.has(offeringCategory(offering))
          ) {
            return false;
          }
          if (!deliveryModes) return true;
          const delivery = offeringDeliveryMode(offering);
          // Life Skills has no source-published delivery mode. It participates
          // only while delivery is unrestricted, never in a specific-mode
          // result that would imply evidence we do not have.
          return delivery === null
            ? deliveryIsUnrestricted
            : deliveryModes.has(delivery);
        })
      : c.offerings;
    if (
      offeringFilterActive &&
      !osrOnlyMatch &&
      matchingOfferings.length === 0
    ) continue;

    // Project the centre summary onto the offerings the reader selected. This
    // keeps "from", price sorting and format labels from leaking a cheaper
    // Life Skills fee into an Academic-only result.
    const projected = offeringFilterActive && !osrOnlyMatch
      ? projectCentreOfferings(c, matchingOfferings)
      : c;

    if (filter.maxPrice !== undefined && !osrOnlyMatch) {
      if (
        projected.parsedPriceFrom === null ||
        projected.parsedPriceFrom > filter.maxPrice
      ) {
        continue;
      }
    }
    if (q) {
      const contact = projected.contact ?? {
        phones: projected.phone ? [projected.phone] : [],
        emails: [],
        websites: [],
      };
      const localized = (projected.localizations ?? [])
        .flatMap((entry) => [entry.name, entry.address])
        .filter(Boolean)
        .join(' ');
      const haystack = normaliseText(
        `${projected.name} ${projected.address.raw} ${projected.address.city ?? ''} ${projected.address.postcode ?? ''} ` +
          `${contact.phones.join(' ')} ${contact.emails.join(' ')} ` +
          `${contact.websites.join(' ')} ${localized}`,
      );
      if (!haystack.includes(q)) continue;
    }

    let distanceKm: number | undefined;
    if (filter.near && isPinnable(projected.geo)) {
      distanceKm = haversineKm(filter.near, projected.geo!);
      if (filter.withinKm !== undefined && distanceKm > filter.withinKm) continue;
    } else if (filter.near && filter.withinKm !== undefined) {
      // No coordinate means we cannot honour a radius filter — exclude rather
      // than silently pretend the centre is nearby.
      continue;
    }

    out.push(
      distanceKm === undefined
        ? projected
        : { ...projected, distanceKm },
    );
  }

  return out;
}

function projectCentreOfferings(
  centre: Centre,
  offerings: TestOffering[],
): Centre {
  const summary = summarizePublishedPrices(offerings);

  return {
    ...centre,
    offerings,
    formats: [...new Set(offerings.map((offering) => offering.format))],
    ...summary,
  };
}

export function sortCentres(
  centres: CentreWithDistance[],
  key: SortKey = 'name',
): CentreWithDistance[] {
  const sorted = [...centres];
  switch (key) {
    case 'price':
      // Centres with no published price sort last rather than as free.
      sorted.sort(
        (a, b) =>
          nullsLast(a.parsedPriceFrom, b.parsedPriceFrom) ||
          a.name.localeCompare(b.name),
      );
      break;
    case 'distance':
      sorted.sort(
        (a, b) => nullsLast(a.distanceKm ?? null, b.distanceKm ?? null) || a.name.localeCompare(b.name),
      );
      break;
    case 'city':
      sorted.sort(
        (a, b) =>
          (a.address.city ?? '').localeCompare(b.address.city ?? '') ||
          a.name.localeCompare(b.name),
      );
      break;
    default:
      sorted.sort((a, b) => a.name.localeCompare(b.name));
  }
  return sorted;
}

function nullsLast(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

/** Distinct cities present in the dataset, with counts, for filter chips. */
export function cityFacets(centres: Centre[]): { city: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const c of centres) {
    if (!isDirectoryVisible(c)) continue;
    const city = c.address.city;
    if (!city) continue;
    counts.set(city, (counts.get(city) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([city, count]) => ({ city, count }))
    .sort((a, b) => b.count - a.count || a.city.localeCompare(b.city));
}

/** Distinct countries present, with counts, for a country filter. */
export function countryFacets(centres: Centre[]): { country: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const c of centres) {
    if (!isDirectoryVisible(c)) continue;
    const country = c.address.country;
    if (!country) continue;
    counts.set(country, (counts.get(country) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([country, count]) => ({ country, count }))
    .sort((a, b) => countryName(a.country).localeCompare(countryName(b.country), 'en'));
}

/**
 * Distinct currencies present, for the price filter. A raw numeric comparison
 * only means anything within one currency — CAD 400 and IDR 400 are nowhere
 * near comparable — so the caller uses this to decide whether "max price" can
 * be shown at all for the current result set.
 */
export function currenciesIn(centres: Centre[]): string[] {
  return [
    ...new Set(
      centres
        .map((c) => c.parsedCurrency)
        .filter((currency): currency is string => Boolean(currency)),
    ),
  ].sort();
}

const PRICE_RANGE_TARGET_STEPS = 45;
const NICE_STEP_MULTIPLIERS = [1, 2, 2.5, 5, 10] as const;

export interface PriceFilterRange {
  currency: string;
  /** Lowest published price among matching centres. */
  rawMin: number;
  /** Highest published price among matching centres. */
  rawMax: number;
  /** Leftmost slider value (aligned to `step`, >= `rawMin`). */
  min: number;
  /** Rightmost slider value (aligned to `step`, >= `rawMax`). */
  max: number;
  /** Human-friendly slider increment, or 0 when all matching centres share one price. */
  step: number;
}

/**
 * Derive a tight, human-friendly slider range from the prices in one currency.
 *
 * The minimum is rounded up to the chosen step so the leftmost slider position
 * still includes the cheapest centre, and the maximum is rounded up so the
 * rightmost position includes every centre and lands on an exact step multiple.
 */
export function computePriceRange(
  currency: string,
  prices: readonly number[],
): PriceFilterRange | null {
  const finite = prices.filter((price) => Number.isFinite(price) && price >= 0);
  if (finite.length === 0) return null;

  let rawMin = finite[0]!;
  let rawMax = finite[0]!;
  for (const price of finite) {
    if (price < rawMin) rawMin = price;
    if (price > rawMax) rawMax = price;
  }

  if (rawMin === rawMax) {
    return {
      currency,
      rawMin,
      rawMax,
      min: rawMin,
      max: rawMax,
      step: 0,
    };
  }

  const span = rawMax - rawMin;
  let step = nicePriceStep(span, PRICE_RANGE_TARGET_STEPS);
  let min = ceilToStep(rawMin, step);
  let max = ceilToStep(rawMax, step);

  // If rounding to a coarse step collapsed the endpoints (e.g. a sub-unit span
  // like 359.10–359.90), fall back to finer decimal steps.
  for (const fallbackStep of [1, 0.5, 0.1, 0.05, 0.01]) {
    if (min < max) break;
    step = fallbackStep;
    min = ceilToStep(rawMin, step);
    max = ceilToStep(rawMax, step);
  }

  if (min >= max) {
    return {
      currency,
      rawMin,
      rawMax,
      min: rawMin,
      max: rawMax,
      step: 0,
    };
  }

  return { currency, rawMin, rawMax, min, max, step };
}

function nicePriceStep(span: number, targetSteps: number): number {
  const raw = span / targetSteps;
  if (raw <= 1) return 1;
  const exponent = Math.floor(Math.log10(raw));
  const magnitude = 10 ** exponent;
  const fraction = raw / magnitude;
  for (const multiplier of NICE_STEP_MULTIPLIERS) {
    // Only use 2.5 at 10+ (25, 250, 2500...) so steps stay whole integers.
    if (multiplier === 2.5 && exponent < 1) continue;
    if (fraction <= multiplier) {
      return Math.round(multiplier * magnitude);
    }
  }
  return Math.round(10 * magnitude);
}

function ceilToStep(value: number, step: number): number {
  const decimals = step < 1 ? Math.max(0, Math.ceil(-Math.log10(step))) : 0;
  const scaled = value / step;
  const snapped = Math.ceil(scaled - 1e-9) * step;
  return decimals > 0 ? Number(snapped.toFixed(decimals)) : Math.round(snapped);
}

/**
 * Operator-neutral price slider range for the current non-price filters.
 *
 * Uses the same universe as `priceFilterCurrencies` so operator toggles never
 * destabilise the slider scale or expose a single-operator currency while
 * alternative operators remain in another currency.
 */
export function priceFilterRange(
  centres: Centre[],
  filter: CentreFilter = {},
): PriceFilterRange | null {
  const matching = filterCentres(centres, {
    ...filter,
    operators: undefined,
    maxPrice: undefined,
  });
  const currencies = currenciesIn(matching);
  if (currencies.length !== 1) return null;
  const currency = currencies[0]!;
  const prices = matching
    .filter((centre) => centre.parsedCurrency === currency)
    .map((centre) => centre.parsedPriceFrom)
    .filter((price): price is number => price !== null);
  return computePriceRange(currency, prices);
}

/**
 * Currencies that can participate in the max-price facet.
 *
 * Operator buttons are alternatives, so the price slider must use the same
 * operator-neutral universe as their counts. Otherwise selecting one operator
 * can expose (for example) a RON slider and then apply that raw number to an
 * alternative operator whose prices are in EUR.
 */
export function priceFilterCurrencies(
  centres: Centre[],
  filter: CentreFilter = {},
): string[] {
  return currenciesIn(
    filterCentres(centres, {
      ...filter,
      operators: undefined,
      maxPrice: undefined,
    }),
  );
}

/**
 * Operator choices with counts under the current non-operator filters.
 *
 * The operator dimension is deliberately removed from `filter`: selecting IDP
 * must not make the British Council and IELTS USA alternatives disappear or
 * report zero solely because they are not selected. The universe and ordering
 * stay stable, while the displayed counts respond to country, search,
 * offering, and price filters.
 */
export function operatorFacets(
  centres: Centre[],
  filter: CentreFilter = {},
): { operator: Operator; count: number }[] {
  const universe = new Map<Operator, number>();
  for (const c of centres) {
    if (!isDirectoryVisible(c)) continue;
    universe.set(c.operator, (universe.get(c.operator) ?? 0) + 1);
  }

  const matchingCounts = new Map<Operator, number>();
  for (const centre of filterCentres(centres, { ...filter, operators: undefined })) {
    matchingCounts.set(centre.operator, (matchingCounts.get(centre.operator) ?? 0) + 1);
  }

  return [...universe.entries()]
    .sort((left, right) => right[1] - left[1])
    .map(([operator]) => ({ operator, count: matchingCounts.get(operator) ?? 0 }));
}
