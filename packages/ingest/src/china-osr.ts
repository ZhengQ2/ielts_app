import { createHash } from 'node:crypto';
import {
  isChinaFullTestCentre,
  type ChinaOsrRecord,
  type ChinaOsrVenue,
} from '@ielts-map/core/china-osr';
import type { Centre } from '@ielts-map/core';
import { chinaOsrCityName, chinaOsrDistrictName } from './china-place-names.ts';
import { stripTags } from './html.ts';

interface SourceVenue extends ChinaOsrVenue {
  sourceCity: string;
}

const universities = new Map(Object.entries({
  // https://www.gaokao.haedu.cn/upload/file/20250326/17429533138219464644.pdf
  郑州工程技术学院: 'Zhengzhou University of Technology',
  // https://chinese.tjut.edu.cn/english/About_Us/About_Us.htm
  天津理工大学: 'Tianjin University of Technology',
}));

// The operator's rows have no IELTS.org IDs. The independently reviewed
// street/building identifiers keep a known label from matching a moved venue.
const fullTestVenues = new Map(Object.entries({
  BC雅思北京机考中心: {
    slug: 'british-council-beijing', sourceAddress: '东三环北路8号亮马河大厦',
    directoryAddress: ['8 East Third Ring Road North', 'Landmark Tower 1'],
  },
  BC雅思北京国贸商圈考场机考考点: {
    slug: 'british-council-beijing-cbd-venue', sourceAddress: '团结湖南里17号团结湖大厦',
    directoryAddress: ['17 Tuanjiehu Nanli', 'Tuanjiehu Tower'],
  },
  'BC雅思北京嘉华世达(崇文门)机考考点': {
    slug: 'british-council-beijing-chivast-education-international-chongwenmen',
    sourceAddress: '崇文门外大街3号新世界中心',
    directoryAddress: ['3 Chongwenmenwai', 'New World Centre'],
  },
  BC雅思上海机考中心: {
    slug: 'british-council-shanghai', sourceAddress: '遵义路150号虹桥南丰城',
    directoryAddress: ['150 Zunyi Road', '1101'],
  },
  BC雅思广州机考中心: {
    slug: 'british-council-guangzhou', sourceAddress: '天河路208号粤海天河城大厦',
    directoryAddress: ['208 Tianhe Road', 'Teem Tower'],
  },
  BC雅思重庆机考中心: {
    slug: 'british-council-chongqing', sourceAddress: '邹容路68号大都会东方广场',
    directoryAddress: ['68 Zourong Road', 'Metropolitan Oriental Plaza'],
  },
}));

function venueTableRows(table: string): string[][] {
  return [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)].map((row) =>
    [...row[1]!.matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)]
      .map((cell) => stripTags(cell[2]!)),
  );
}

export class ChinaOsrVenueListMoved extends Error {}

export function parseChinaOsrVenues(html: string): SourceVenue[] {
  const tables = [...html.matchAll(/<table\b[^>]*>[\s\S]*?<\/table\s*>/gi)]
    .map((table) => venueTableRows(table[0]))
    .filter((rows) => rows[0]?.join(' ') === '城市 考点名称 考点位置');
  if (tables.length === 0) {
    const content = normalizeLabel(stripTags(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')));
    if (/考点信息中国大陆地区考点.{0,400}详细考点地址和考试日期.{0,100}微信小程序.{0,30}雅思考试官方服务平台/u.test(content)) {
      throw new ChinaOsrVenueListMoved('British Council China now lists individual OSR venue details in its WeChat Mini Program.');
    }
  }
  if (tables.length !== 1) throw new Error(`Expected one China OSR venue table; found ${tables.length}.`);

  const venues: SourceVenue[] = [];
  const labels = new Set<string>();
  let sourceCity = '';
  for (const cells of tables[0]!.slice(1)) {
    if (cells.every((cell) => cell === '')) continue;
    if (cells.length === 3 && cells[0]) sourceCity = cells[0];
    const [sourceName, address] = cells.slice(-2);
    if ((cells.length !== 2 && cells.length !== 3) || !sourceCity || !sourceName || !address) {
      throw new Error(`Incomplete China OSR venue row: ${JSON.stringify(cells)}`);
    }
    const label = normalizeLabel(sourceName);
    if (labels.has(label)) throw new Error(`Duplicate China OSR venue row: ${sourceName}`);
    labels.add(label);
    venues.push({ sourceCity, sourceName, address });
  }

  const advertised = stripTags(html).match(/以下\s*(\d+)\s*个考点/);
  if (!venues.length || (advertised && Number(advertised[1]) !== venues.length)) {
    throw new Error(`China OSR venue count mismatch: parsed ${venues.length}, advertised ${advertised?.[1] ?? 'unknown'}.`);
  }
  return venues;
}

function normalizeLabel(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '');
}

function addressKey(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function directoryAddressContains(address: string, part: string): boolean {
  const words = (value: string) => value.normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return ` ${words(address)} `.includes(` ${words(part)} `);
}

function translateVenue(venue: SourceVenue): ChinaOsrRecord {
  const sourceCity = normalizeLabel(venue.sourceCity);
  const city = chinaOsrCityName(sourceCity);
  const place = normalizeLabel(venue.sourceName).match(/^BC雅思单科重考(.+)考点$/)?.[1];
  if (!city || !place) throw new Error('Unrecognized OSR-only venue name or city.');

  const university = universities.get(place);
  const district = place.startsWith(sourceCity)
    ? chinaOsrDistrictName(sourceCity, place.slice(sourceCity.length))
    : undefined;
  const title = university ?? (district ? `${city} ${district}` : undefined);
  if (!title) throw new Error('Review the Guobiao place spelling or add the university’s official English name.');

  const id = `bc-osr-${title.toLowerCase().replaceAll("'", '').replace(/[^a-z0-9]+/g, '-')}`;
  return { id, name: `BC OSR ${title} Test Centre`, city, sourceName: venue.sourceName, address: venue.address };
}

function matchFullTestVenue(
  venue: SourceVenue,
  centres: readonly Centre[],
  historical: readonly Centre[],
): ChinaOsrRecord {
  const city = chinaOsrCityName(normalizeLabel(venue.sourceCity)) ?? venue.sourceCity;
  const osrOnly = {
    sourceName: venue.sourceName,
    address: venue.address,
    id: `bc-osr-${createHash('sha256').update(normalizeLabel(`${venue.sourceCity}:${venue.sourceName}`)).digest('hex').slice(0, 16)}`,
    name: venue.sourceName,
    city,
  };
  const reviewed = fullTestVenues.get(normalizeLabel(venue.sourceName));
  if (!reviewed || !addressKey(venue.address).includes(addressKey(reviewed.sourceAddress))) return osrOnly;

  const sameVenue = (centre: Centre) => isChinaFullTestCentre(centre) &&
    (centre.ieltsOrgSlug === reviewed.slug || centre.mergedSlugs.includes(reviewed.slug)) &&
    reviewed.directoryAddress.every((part) => directoryAddressContains(centre.address.raw, part));
  const matches = centres.filter(sameVenue);
  if (matches.length > 1) return osrOnly;
  const legacy = historical.find(sameVenue);
  const location = matches[0] ?? legacy;
  if (!location) return osrOnly;
  return {
    sourceName: venue.sourceName,
    address: venue.address,
    fullTestSlug: reviewed.slug,
    fullTestAddress: location.address.raw,
    fallback: { id: `bc-osr-${reviewed.slug}`, name: (legacy ?? location).name, city },
  };
}

export function scanChinaOsrVenues(html: string, centres: readonly Centre[], historical: readonly Centre[] = []) {
  const venues = parseChinaOsrVenues(html);
  const records: ChinaOsrRecord[] = [];
  const issues: { venue: SourceVenue; message: string }[] = [];
  for (const venue of venues) {
    try {
      const label = normalizeLabel(venue.sourceName);
      records.push(/^BC雅思(?!单科重考).+(?:机考中心|机考考点)$/.test(label)
        ? matchFullTestVenue(venue, centres, historical)
        : translateVenue(venue));
    } catch (error) {
      issues.push({ venue, message: (error as Error).message });
    }
  }

  records.sort((a, b) => a.sourceName.localeCompare(b.sourceName, 'zh-CN'));
  return { venuesScanned: venues.length, records, issues };
}
