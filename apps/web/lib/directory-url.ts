import type {
  OfferingDeliveryMode,
  Operator,
  SortKey,
  TestCategory,
  TestModule,
} from '@ielts-map/core';
import {
  DEFAULT_DELIVERY_MODES,
  DEFAULT_TEST_CATEGORIES,
  DEFAULT_TEST_MODULES,
  offeringFilterFromSearch,
} from './offering-filter';

export type DirectoryMode = 'full_test' | 'osr';

export interface DirectoryCityParam {
  label: string;
  center: { lat: number; lng: number };
  bounds: { north: number; south: number; east: number; west: number } | null;
}

export interface DirectoryMapView {
  center: { lat: number; lng: number };
  zoom: number;
}

/**
 * Everything the home page needs to rebuild a search after Back navigation
 * or from a shared link. Browser geolocation is deliberately absent: the
 * reader's coordinate stays in memory and never enters a copyable URL.
 */
export interface DirectoryUrlState {
  mode: DirectoryMode;
  originalOperator: Operator | '';
  originalCountry: string;
  query: string;
  city: DirectoryCityParam | null;
  country: string;
  operators: Operator[];
  testModules: TestModule[];
  testCategories: TestCategory[];
  deliveryModes: OfferingDeliveryMode[];
  maxPrice: number | null;
  sort: SortKey | null;
  map: DirectoryMapView | null;
}

const OPERATORS = new Set<Operator>(['IDP', 'British Council', 'IELTS USA']);
const SORT_KEYS = new Set<SortKey>(['name', 'price', 'distance', 'city']);
const COUNTRY_CODE = /^[A-Z]{2}$/;

function numbers<T extends number[]>(value: string | null, count: T['length']): T | null {
  if (!value) return null;
  const parts = value.split(',').map(Number);
  return parts.length === count && parts.every(Number.isFinite) ? (parts as T) : null;
}

function round(value: number, digits = 5): string {
  return String(Number(value.toFixed(digits)));
}

function sameSelection<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((value) => right.includes(value));
}

export function parseDirectoryUrl(search: string): DirectoryUrlState {
  const params = new URLSearchParams(search);
  const mode: DirectoryMode = params.get('mode') === 'osr' ? 'osr' : 'full_test';

  const from = params.get('from') as Operator | null;
  const originalOperator = mode === 'osr' && from && OPERATORS.has(from) ? from : '';
  const fromCountry = params.get('fromCountry')?.toUpperCase() ?? '';
  const originalCountry =
    originalOperator && COUNTRY_CODE.test(fromCountry) ? fromCountry : '';

  const query = params.get('q')?.trim() ?? '';
  const near = numbers<[number, number]>(params.get('near'), 2);
  const box = numbers<[number, number, number, number]>(params.get('bounds'), 4);
  const city: DirectoryCityParam | null =
    query && near
      ? {
          label: query,
          center: { lat: near[0], lng: near[1] },
          bounds: box
            ? { south: box[0], west: box[1], north: box[2], east: box[3] }
            : null,
        }
      : null;

  const countryParam = params.get('country')?.toUpperCase() ?? '';
  const country = COUNTRY_CODE.test(countryParam) ? countryParam : '';

  const operators =
    mode === 'full_test'
      ? [...new Set(params.getAll('operator'))].filter((value): value is Operator =>
          OPERATORS.has(value as Operator),
        )
      : [];

  const offering = mode === 'full_test' ? offeringFilterFromSearch(params) : null;

  // Zero is a real slider value; an empty or missing param is not.
  const maxPriceParam = params.get('maxPrice')?.trim();
  const maxPriceValue = maxPriceParam ? Number(maxPriceParam) : Number.NaN;
  const maxPrice =
    mode === 'full_test' && Number.isFinite(maxPriceValue) && maxPriceValue >= 0
      ? maxPriceValue
      : null;

  const sortParam = params.get('sort') as SortKey | null;
  const sort = sortParam && SORT_KEYS.has(sortParam) ? sortParam : null;

  const view = numbers<[number, number, number]>(params.get('map'), 3);
  const map =
    view && Math.abs(view[0]) <= 90 && Math.abs(view[1]) <= 180 && view[2] >= 0
      ? { center: { lat: view[0], lng: view[1] }, zoom: view[2] }
      : null;

  return {
    mode,
    originalOperator,
    originalCountry,
    query,
    city,
    country,
    operators,
    testModules: offering?.testModules ?? [...DEFAULT_TEST_MODULES],
    testCategories: offering?.testCategories ?? [...DEFAULT_TEST_CATEGORIES],
    deliveryModes: offering?.deliveryModes ?? [...DEFAULT_DELIVERY_MODES],
    maxPrice,
    sort,
    map,
  };
}

/** Serialize only non-default values so a fresh visit keeps a bare URL. */
export function directoryUrlSearch(state: DirectoryUrlState): string {
  const params = new URLSearchParams();
  if (state.mode === 'osr') {
    params.set('mode', 'osr');
    if (state.originalOperator) params.set('from', state.originalOperator);
    if (state.originalCountry) params.set('fromCountry', state.originalCountry);
  }
  if (state.query) params.set('q', state.query);
  if (state.city) {
    params.set('near', `${round(state.city.center.lat)},${round(state.city.center.lng)}`);
    const b = state.city.bounds;
    if (b) {
      params.set(
        'bounds',
        [b.south, b.west, b.north, b.east].map((value) => round(value)).join(','),
      );
    }
  }
  if (state.country) params.set('country', state.country);
  if (state.mode === 'full_test') {
    for (const operator of state.operators) params.append('operator', operator);
    if (!sameSelection(state.testModules, DEFAULT_TEST_MODULES)) {
      // An empty selection still needs the key so it is not read as default.
      if (state.testModules.length === 0) params.set('module', '');
      for (const value of state.testModules) params.append('module', value);
    }
    if (!sameSelection(state.testCategories, DEFAULT_TEST_CATEGORIES)) {
      if (state.testCategories.length === 0) params.set('category', '');
      for (const value of state.testCategories) params.append('category', value);
    }
    if (!sameSelection(state.deliveryModes, DEFAULT_DELIVERY_MODES)) {
      if (state.deliveryModes.length === 0) params.set('delivery', '');
      for (const value of state.deliveryModes) params.append('delivery', value);
    }
    if (state.maxPrice !== null) params.set('maxPrice', String(state.maxPrice));
  }
  if (state.sort) params.set('sort', state.sort);
  if (state.map) {
    params.set(
      'map',
      `${round(state.map.center.lat)},${round(state.map.center.lng)},${round(state.map.zoom, 2)}`,
    );
  }
  const search = params.toString();
  return search ? `?${search}` : '';
}
