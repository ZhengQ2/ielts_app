import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { assertPublished, readExport } from './verify-site-deployment.mjs';

const exec = promisify(execFile);
const script = new URL('./publish-aws.sh', import.meta.url).pathname;
const html = '<html><body>Current build</body></html>';
const feed = { country: 'ALL', generatedAt: '2026-11-08T02:11:48.521Z', centres: [{ id: 'current' }] };

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ielts-publish-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(directory, '_next/static'), { recursive: true });
  await mkdir(path.join(directory, 'data'));
  await writeFile(path.join(directory, 'index.html'), html);
  await writeFile(path.join(directory, 'data/centres.json'), JSON.stringify(feed));
  return directory;
}

test('a missing, empty or country-only export cannot replace production', async (t) => {
  const directory = await fixture(t);
  const expected = await readExport(directory);
  assert.equal(expected.html, html);
  for (const invalid of [{ ...feed, centres: [] }, { ...feed, country: 'CA' }, { ...feed, generatedAt: null }]) {
    await writeFile(path.join(directory, 'data/centres.json'), JSON.stringify(invalid));
    await assert.rejects(readExport(directory));
    await assert.rejects(exec('bash', [script], { env: { ...process.env, SITE_EXPORT_DIR: directory } }));
  }
});

test('verification rejects stale pages/feed but accepts administrator record overrides', () => {
  const expected = { html, feed };
  assert.throws(() => assertPublished(expected, '<html>Old build</html>', feed));
  assert.throws(() => assertPublished(expected, html, { ...feed, generatedAt: '2026-08-03T00:00:00Z' }));
  assert.throws(() => assertPublished(expected, html, { ...feed, centres: [] }));
  assert.doesNotThrow(() => assertPublished(expected, html, { ...feed, centres: [{ id: 'admin-created' }] }));
});

test('publishing removes obsolete pages, preserves old assets and verifies after invalidation', async (t) => {
  const directory = await fixture(t);
  const bin = path.join(directory, 'bin');
  const log = path.join(directory, 'calls');
  await mkdir(bin);
  await writeFile(path.join(bin, 'aws'), `#!/bin/bash
echo "$*" >> "$TEST_CALL_LOG"
case "$1 $2" in
  'cloudformation describe-stacks')
    case "$*" in *BucketName*) echo site-bucket;; *) echo distribution-id;; esac;;
  's3 sync') if [ "\$TEST_FAIL_UPLOAD" = 1 ]; then exit 1; fi;;
  'cloudfront create-invalidation') echo invalidation-id;;
esac
`, { mode: 0o755 });
  // The public-response comparison is covered above. Record when the script
  // requests verification, without contacting a real production site.
  await writeFile(path.join(bin, 'node'), `#!/bin/bash
if [ "$#" = 3 ]; then echo verify >> "$TEST_CALL_LOG"; exit 0; fi
exec "$TEST_REAL_NODE" "$@"
`, { mode: 0o755 });
  const env = {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, SITE_EXPORT_DIR: directory,
    TEST_CALL_LOG: log, TEST_REAL_NODE: process.execPath,
  };
  await exec('bash', [script], { env });
  const calls = (await readFile(log, 'utf8')).trim().split('\n');
  const uploads = calls.filter((line) => line.startsWith('s3 sync'));
  assert.equal(uploads.length, 2);
  assert.doesNotMatch(uploads[0], /--delete/);
  assert.match(uploads[1], /--delete --exclude _next\/static\/\*/);
  assert.ok(calls.findIndex((line) => line.startsWith('cloudfront wait invalidation-completed')) < calls.indexOf('verify'));
  await writeFile(log, '');
  await assert.rejects(exec('bash', [script], { env: { ...env, TEST_FAIL_UPLOAD: '1' } }));
  assert.doesNotMatch(await readFile(log, 'utf8'), /cloudfront|verify/);
});
