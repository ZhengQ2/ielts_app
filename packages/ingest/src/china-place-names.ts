import { readFileSync } from 'node:fs';

const header = 'id,pid,deep,name,pinyin_prefix,pinyin,ext_id,ext_name';
const divisionRow = /^(\d+),(\d+),([012]),"([^"]*)","[^"]*","([a-zü ]+)","[^"]*","([^"]*)"$/u;

interface Division {
  id: string;
  parent: string;
  level: number;
  short: string;
  syllables: string[];
  name: string;
}

const csv = readFileSync(new URL('../data/area-city-level3.csv', import.meta.url), 'utf8');
const [columns, ...lines] = csv.replace(/^\uFEFF/u, '').trimEnd().split(/\r?\n/u);
if (columns !== header) throw new Error('Unexpected AreaCity administrative division CSV header.');

const divisions = new Map<string, Division>();
for (const line of lines) {
  const match = line.match(divisionRow);
  if (!match) throw new Error(`Invalid AreaCity administrative division row: ${line}`);
  const [, id, parent, level, short, pinyin, name] = match as [string, string, string, string, string, string, string];
  if (divisions.has(id)) throw new Error(`Duplicate AreaCity administrative division ID: ${id}`);
  divisions.set(id, { id, parent, level: Number(level), short, syllables: pinyin.trim().split(/ +/u), name });
}

function properName(syllables: readonly string[]): string {
  const pinyin = syllables.map((syllable, i) => i > 0 && /^[aoe]/u.test(syllable)
    ? `'${syllable}`
    : syllable).join('');
  return pinyin.charAt(0).toUpperCase() + pinyin.slice(1);
}

function matchingCities(city: string): Division[] {
  return [...divisions.values()].filter((division) => /^[1-6]/u.test(division.id) &&
    (division.short === city || division.name === city) &&
    (division.level === 1 || (division.level === 0 && division.name.endsWith('市'))),
  );
}

export function chinaOsrCityName(city: string): string | undefined {
  const names = new Set(matchingCities(city).map((division) => properName(division.syllables)));
  return names.size === 1 ? [...names][0] : undefined;
}

export function chinaOsrDistrictName(city: string, district: string): string | undefined {
  const suffix = district.match(/(?:新区|区)$/u)?.[0];
  if (!suffix) return undefined;
  const cityIds = new Set(matchingCities(city).map((division) => division.id));
  const matches = [...divisions.values()].filter((division) => {
    if (division.level !== 2 || division.name !== district) return false;
    const parent = divisions.get(division.parent);
    return parent && (cityIds.has(parent.id) || cityIds.has(parent.parent));
  });
  if (matches.length !== 1) return undefined;

  const { short, syllables } = matches[0]!;
  const stem = district.slice(0, -suffix.length);
  // AreaCity can keep the generic suffix in its short-name field (两江新区).
  // Only trim syllables when its documented short name confirms that split.
  const spelling = short === stem ? syllables
    : short === district && syllables.length === [...district].length
      ? syllables.slice(0, -suffix.length)
      : null;
  if (!spelling?.length) return undefined;

  return `${properName(spelling)} ${suffix === '新区' ? 'New Area' : 'District'}`;
}
