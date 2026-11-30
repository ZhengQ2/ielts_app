import assert from 'node:assert/strict';
import test from 'node:test';
import type { Centre } from '@ielts-map/core';
import { applyChinaFullTestRecovery, applyChinaOsrSnapshot } from '@ielts-map/core/china-osr';
import { filterCentres } from '@ielts-map/core';
import { ChinaOsrVenueListMoved, parseChinaOsrVenues, scanChinaOsrVenues } from '../src/china-osr.ts';
import { recoverChinaFullTestCentres } from '../src/china-full-test-recovery.ts';

const beijingAddress = '北京市朝阳区东三环北路8号亮马河大厦办公楼1座3层';
const officialTable = `
  <p>以下5个考点</p>
  <table><thead><tr><th>城市</th><th>考点名称</th><th>考点位置</th></tr></thead><tbody>
    <tr><td rowspan="2">北京</td><td><span>BC雅思北京机考中心</span></td><td>${beijingAddress}</td></tr>
    <tr><td>BC雅思北京国贸商圈考场机考考点</td><td>北京市朝阳区团结湖南里17号团结湖大厦</td></tr>
    <tr><td>西安</td><td>BC雅思单科重考西安雁塔区考点</td><td>陕西省西安市雁塔区吉祥路179号</td></tr>
    <tr><td>重庆</td><td>BC雅思单科重考重庆两江新区考点</td><td>重庆市两江新区食品城大道18号</td></tr>
    <tr><td>天津</td><td>BC雅思单科重考天津理工大学考点</td><td>天津市西青区宾水西道391号</td></tr>
    <tr><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>
  </tbody></table>`;

const fullTestCentre = {
  id: 'beijing-canonical',
  name: 'British Council Beijing',
  ieltsOrgSlug: 'beijing-canonical',
  mergedSlugs: ['british-council-beijing'],
  operator: 'British Council',
  address: { country: 'CN', raw: '3F, Landmark Tower 1, 8 East Third Ring Road North, Chaoyang, Beijing' },
  sources: [],
  isPublishable: true,
  offerings: [{ kind: 'academic', format: 'computer_delivered', module: 'academic' }],
} as Centre;

test('lists an unmatched computer-test row as OSR-only alongside a verified full-test match', () => {
  const parsed = parseChinaOsrVenues(officialTable);
  assert.equal(parsed[1]?.sourceCity, '北京');
  const scan = scanChinaOsrVenues(officialTable, [fullTestCentre]);
  assert.equal(scan.venuesScanned, 5);
  assert.equal(scan.issues.length, 0);
  assert.deepEqual(scan.records.filter((record) => 'name' in record).map(({ name }) => name).sort(), [
    'BC OSR Chongqing Liangjiang New Area Test Centre',
    'BC OSR Tianjin University of Technology Test Centre',
    "BC OSR Xi'an Yanta District Test Centre",
    'BC雅思北京国贸商圈考场机考考点',
  ]);

  const snapshot = { records: scan.records, generatedAt: '2026-11-29T00:00:00.000Z' };
  const combined = applyChinaOsrSnapshot([fullTestCentre], snapshot);
  const matched = combined[0]!;
  assert.equal(matched.offersOneSkillRetake, true);
  assert.equal(matched.oneSkillRetakeOnly, undefined);
  assert.equal(matched.sources[0]?.source, 'British Council China');
  const standalone = combined.slice(1);
  assert.equal(standalone.length, 4);
  assert.ok(standalone.every((centre) => centre.oneSkillRetakeOnly && centre.offerings.length === 0));
  assert.deepEqual(filterCentres(standalone, { oneSkillRetake: true }).map(({ id }) => id), standalone.map(({ id }) => id));
});

test('checks both the operator and the street number before applying a full-test badge', () => {
  for (const candidate of [
    { ...fullTestCentre, operator: 'IDP' } as const,
    { ...fullTestCentre, address: { ...fullTestCentre.address, raw: fullTestCentre.address.raw.replace('8 East', '18 East') } },
  ]) {
    const scan = scanChinaOsrVenues(officialTable, [candidate]);
    assert.equal(scan.issues.length, 0);
    assert.equal(scan.records.some((record) => 'fullTestSlug' in record), false);
  }
  const moved = scanChinaOsrVenues(officialTable.replace('北路8号', '北路18号'), [fullTestCentre]);
  assert.equal(moved.records.some((record) => 'fullTestSlug' in record), false);
});

test('rejects a truncated listing and flags an unreviewed translation while processing other venues', () => {
  assert.throws(() => scanChinaOsrVenues(officialTable.replace('以下5', '以下6'), []), /venue count mismatch/);
  const scan = scanChinaOsrVenues(officialTable.replace('重庆两江新区考点', '重庆雁塔区考点'), [fullTestCentre]);
  assert.equal(scan.venuesScanned, 5);
  assert.equal(scan.records.length, 4);
  assert.ok(scan.issues.some(({ venue }) => venue.sourceName.includes('重庆雁塔区')));
});

test('distinguishes the published WeChat venue notice from an unexpected missing table', () => {
  const moved = `<h2>考点信息</h2><p>中国大陆地区考点已覆盖北京、上海。
    详细考点地址和考试日期，请详见微信小程序“雅思考试官方服务平台”。</p>`;
  assert.throws(() => parseChinaOsrVenues(moved), ChinaOsrVenueListMoved);
  assert.throws(() => parseChinaOsrVenues(`<script>"${moved}"</script>`), {
    message: 'Expected one China OSR venue table; found 0.',
  });
  assert.throws(() => parseChinaOsrVenues('<h1>Service temporarily unavailable</h1>'), {
    message: 'Expected one China OSR venue table; found 0.',
  });
});

test('a newly listed district resolves from the administrative dataset', () => {
  const table = officialTable.replaceAll('雁塔区', '未央区');
  const scan = scanChinaOsrVenues(table, [fullTestCentre]);
  assert.equal(scan.issues.length, 0);
  assert.ok(scan.records.some((record) => 'name' in record &&
    record.name === "BC OSR Xi'an Weiyang District Test Centre"));
});

test('the NEEA register restores the archival name and supersedes its OSR-only fallback', () => {
  const historical = { ...fullTestCentre, id: 'british-council-beijing', ieltsOrgSlug: 'british-council-beijing', mergedSlugs: [] };
  const generatedAt = '2026-11-30T00:00:00.000Z';
  const snapshot = { generatedAt, records: scanChinaOsrVenues(officialTable, [], [historical]).records };
  const fallback = applyChinaOsrSnapshot([], snapshot).find((centre) => centre.name === historical.name);
  assert.equal(fallback?.oneSkillRetakeOnly, true);

  const index = `<div class="content"><table>
    <tr><td>考点名称</td><td>进校要求</td></tr>
    <tr><td>British Council 北京雅思机考考点</td><td>详细要求</td></tr>
  </table></div>`;
  const fees = '<table><tr><td>雅思考试（IELTS）- 学术类/培训类</td><td>1990元</td></tr></table>';
  const recovered = recoverChinaFullTestCentres(index, fees, [], [historical], generatedAt);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0]!.name, historical.name);
  assert.equal(recovered[0]!.parsedPriceFrom, 1990);
  const directory = applyChinaOsrSnapshot(applyChinaFullTestRecovery([], { generatedAt, centres: recovered }), snapshot);
  const matches = directory.filter((centre) => centre.name === historical.name);
  assert.equal(matches.length, 1);
  assert.equal(matches[0]!.offersOneSkillRetake, true);
  assert.equal(matches[0]!.oneSkillRetakeOnly, false);
  assert.equal(recoverChinaFullTestCentres(index, fees, [historical], [historical], generatedAt).length, 0);
  assert.throws(() => recoverChinaFullTestCentres(index.replace('机考', '纸笔'), fees, [], [historical], generatedAt), /no recognized computer-test venues/);
});
