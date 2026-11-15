import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

export async function readExport(directory) {
  const html = await readFile(path.join(directory, 'index.html'), 'utf8');
  const feed = JSON.parse(await readFile(path.join(directory, 'data/centres.json'), 'utf8'));
  assert.ok(html.includes('</html>'), 'Refusing to publish an incomplete homepage');
  assert.ok((await stat(path.join(directory, '_next/static'))).isDirectory(), 'Build assets missing');
  assert.equal(feed.country, 'ALL', 'Only the worldwide feed may replace production');
  assert.ok(Array.isArray(feed.centres) && feed.centres.length > 0, 'Centre feed is empty');
  assert.ok(Number.isFinite(Date.parse(feed.generatedAt)), 'Feed refresh date missing');
  return { html, feed };
}

export function assertPublished(expected, html, feed) {
  assert.equal(html, expected.html, 'The public homepage is still serving a different build');
  assert.equal(feed.generatedAt, expected.feed.generatedAt, 'The public centre feed is stale');
  assert.equal(feed.country, expected.feed.country, 'The public centre feed has the wrong scope');
  // Administrator overrides can change the public count and record contents.
  assert.ok(Array.isArray(feed.centres) && feed.centres.length > 0, 'The public centre feed is empty');
}

export async function verifyDeployment(directory, siteUrl) {
  const expected = await readExport(directory);
  for (let attempt = 1; attempt <= 12; attempt++) {
    try {
      const [page, feed] = await Promise.all([
        fetch(new URL('/', siteUrl), { signal: AbortSignal.timeout(15_000) }),
        fetch(new URL('/data/centres.json', siteUrl), { signal: AbortSignal.timeout(15_000) }),
      ]);
      assert.ok(page.ok && feed.ok, `Public responses returned ${page.status}/${feed.status}`);
      assertPublished(expected, await page.text(), await feed.json());
      console.log(`Verified public website and centre feed (${expected.feed.generatedAt})`);
      return;
    } catch (error) {
      if (attempt === 12) throw error;
      console.log(`Waiting for the public build/feed to refresh (${attempt}/12): ${error.message}`);
      await delay(10_000);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [directory, siteUrl] = process.argv.slice(2);
  if (!directory) throw new Error('Usage: verify-site-deployment.mjs <export directory> [site URL]');
  if (siteUrl) await verifyDeployment(directory, siteUrl);
  else await readExport(directory);
}
