import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { CentreDataset } from '@ielts-map/core';
import { ALPHA3_TO_ALPHA2 } from '../src/country-index.ts';
import type { HistoricalCentre } from '../src/centre-history.ts';

const exec = promisify(execFile);
const source = fileURLToPath(new URL('../', import.meta.url));
const ielts = 'https://ielts.org';

test('the refresh publishes valid updates alongside warnings and reuses historical pins', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ielts-refresh-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const ingest = path.join(root, 'packages', 'ingest');
  await fs.mkdir(ingest, { recursive: true });
  await fs.cp(path.join(source, 'src'), path.join(ingest, 'src'), { recursive: true });
  await fs.copyFile(path.join(source, 'package.json'), path.join(ingest, 'package.json'));
  await fs.symlink(path.resolve(source, '../../node_modules'), path.join(root, 'node_modules'));
  const mockFetch = path.join(root, 'local-fixtures.mjs');
  await fs.writeFile(mockFetch, 'globalThis.fetch = async () => new Response(null, { status: 404 });\n');
  const output = path.join(root, 'outputs');
  const active = path.join(root, 'packages', 'core', 'data', 'centres.all.json');
  await fs.mkdir(path.dirname(active), { recursive: true });
  await fs.writeFile(path.join(path.dirname(active), 'centre-overrides.json'), '{"version":1,"overrides":[]}');
  const report = path.join(root, '.artifacts', 'centre-quality.all.json');
  const history = path.join(root, 'data', 'centre-history.json');
  const refresh = async () => {
    await fs.writeFile(output, '');
    return exec(process.execPath, [
      '--experimental-strip-types', '--import', mockFetch, 'src/cli.ts', '--all', '--no-geocode',
    ], {
      cwd: ingest,
      env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: '', GITHUB_ACTIONS: 'true' },
    });
  };
  const dataset = async () => JSON.parse(await fs.readFile(active, 'utf8')) as CentreDataset;
  const cache = async (type: string, url: string, body: string) => {
    const dir = path.join(root, '.cache', type);
    const hash = createHash('sha1').update(url).digest('hex').slice(0, 16);
    const slug = url.replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9]+/g, '_').slice(-80);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `${slug}.${hash}.html`), body);
  };

  const slugs = Array.from({ length: 122 }, (_, i) => `fixture-${i}-venue`);
  const centreUrl = (slug: string) => `${ielts}/test-centres/${slug}`;
  const countries = [...new Set(['alb', 'can', ...Object.keys(ALPHA3_TO_ALPHA2).slice(0, 50)])];
  const listing = (country: string) => `${ielts}/test-centres?country=${country}&city=all&expanded=false`;
  const sitemap = `${ielts}/sitemaps-1-testCentres-p1.xml`;
  const writeCentrePage = (
    slug: string,
    streetNumber: number,
    price = 359,
    bookingUrl = 'https://bxsearch.ielts.idp.com/wizard',
  ) => cache('pages', centreUrl(slug), `
    <h1 class="test-center-header__title">Venue ${createHash('sha1').update(slug).digest('hex').slice(0, 12)}</h1>
    <h5 class="test-center-header__content-column-heading">Address</h5>
    <p>${streetNumber} 6 Ave SW</p><p>Calgary</p><p>Alberta</p><p>T2P 0T8</p>
    <div class="ielts-tests-available__test-row">
      <h6 class="ielts-tests-available__test-row-title">IELTS Academic on computer</h6>
      <p class="ielts-tests-available__test-row-price">CAD ${price}</p>
      <a href="${bookingUrl}">Book A Test</a>
    </div>`);
  const writeDiscovery = async (listed: string[], osr: number) => {
    const cards = listed.map((slug, i) =>
      `<a class="test-centre-card" href="${centreUrl(slug)}">${i < osr ? '<div class="test-centre-card__osr">One Skill Retake</div>' : ''}` +
      '<div class="test-centre-card__formats-box">Computer</div></a>',
    );
    await Promise.all([
      cache('sitemaps', `${ielts}/sitemap.xml`, `<sitemapindex><sitemap><loc>${sitemap}</loc></sitemap></sitemapindex>`),
      cache('sitemaps', sitemap, `<urlset>${listed.map((slug) => `<url><loc>${centreUrl(slug)}</loc></url>`).join('')}</urlset>`),
      cache('listings', listing('can'), cards.join('')),
    ]);
  };
  await Promise.all([
    ...countries.filter((country) => country !== 'can').map((country) => cache(
      'listings', listing(country),
      `<select>${countries.map((code) => `<option value="${code}">${code}</option>`).join('')}</select>`,
    )),
    ...slugs.map((slug, i) => writeCentrePage(slug, i + 100)),
  ]);

  await writeDiscovery(slugs, slugs.length);
  await refresh();
  const initial = await dataset();
  assert.equal(initial.centres.length, 122);
  const departing = initial.centres.find((centre) => centre.id === slugs.at(-1))!;
  assert.ok(departing.offersOneSkillRetake);
  const pin = {
    lat: 51.048, lng: -114.076, precision: 'rooftop', source: 'admin', coordinateSystem: 'WGS84',
    verification: 'verified', evidencePaths: ['admin'], agreementKm: null, confidence: 0.95,
  } as const;
  departing.geo = { ...pin, evidencePaths: ['admin'] };
  await fs.writeFile(active, JSON.stringify(initial));

  await writeDiscovery(slugs.slice(0, -1), 101);
  const warned = await refresh();
  assert.match(warned.stderr, /::warning::21 OSR badge removals/);
  assert.match(await fs.readFile(output, 'utf8'), /changed=true/);
  const updated = await dataset();
  assert.equal(updated.centres.length, 121);
  assert.equal(updated.centres.filter((centre) => centre.offersOneSkillRetake).length, 101);
  const { entries } = JSON.parse(await fs.readFile(history, 'utf8')) as { entries: HistoricalCentre[] };
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0]?.centre.geo, departing.geo);
  assert.equal(JSON.parse(await fs.readFile(report, 'utf8')).osrChanges.removed.length, 21);

  await writeDiscovery(slugs, 101);
  await refresh();
  const beforeCollision = await dataset();
  const returned = beforeCollision.centres.find((centre) => centre.id === departing.id)!;
  assert.deepEqual(returned.geo, departing.geo);
  assert.equal(returned.firstSeenAt, departing.firstSeenAt);
  assert.equal(returned.offersOneSkillRetake, false);

  const collisionId = slugs[0]!;
  const unaffected = slugs[1]!;
  const competingSlug = `${collisionId}-2`;
  await Promise.all([
    writeDiscovery([...slugs, competingSlug], 101),
    writeCentrePage(competingSlug, 999, 359, 'https://ieltsregistration.britishcouncil.org/ors/find-test'),
    writeCentrePage(unaffected, 101, 399),
  ]);
  const partial = await refresh();
  assert.match(partial.stderr, /::warning::1 centre ID collision/);
  assert.match(await fs.readFile(output, 'utf8'), /changed=true/);
  const afterCollision = await dataset();
  assert.equal(afterCollision.centres.length, beforeCollision.centres.length);
  assert.deepEqual(
    afterCollision.centres.find((centre) => centre.id === collisionId),
    beforeCollision.centres.find((centre) => centre.id === collisionId),
  );
  assert.equal(afterCollision.centres.find((centre) => centre.id === unaffected)?.parsedPriceFrom, 399);
  const collisionReport = JSON.parse(await fs.readFile(report, 'utf8'));
  assert.deepEqual(collisionReport.sourceRefresh.idCollisions, [
    { id: collisionId, slugs: [collisionId, competingSlug] },
  ]);

  await fs.rm(path.join(root, '.cache', 'sitemaps'), { recursive: true });
  await fs.rm(path.join(root, '.cache', 'listings'), { recursive: true });
  const previous = await fs.readFile(active, 'utf8');
  const outage = await refresh();
  assert.match(outage.stderr, /IELTS\.org sitemap was unavailable/);
  assert.match(outage.stderr, /122 centre\(s\) kept their previous records/);
  assert.match(await fs.readFile(output, 'utf8'), /changed=false/);
  assert.equal(await fs.readFile(active, 'utf8'), previous);

  await fs.rm(active);
  await assert.rejects(refresh, { message: /No usable centre records for ALL and no previous dataset/ });
});
