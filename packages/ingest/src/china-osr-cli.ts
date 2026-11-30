import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { BRITISH_COUNCIL_CHINA_OSR_GUIDE, type CentreDataset } from '@ielts-map/core';
import { applyChinaFullTestRecovery, type ChinaFullTestRecovery, type ChinaOsrSnapshot } from '@ielts-map/core/china-osr';
import { DATA_DIR, REPO_ROOT, REPORT_DIR } from './config.ts';
import { readCentreHistory } from './centre-history.ts';
import { preRemovalChinaCentres } from './china-full-test-recovery.ts';
import { ChinaOsrVenueListMoved, scanChinaOsrVenues } from './china-osr.ts';
import { fetchText } from './fetcher.ts';

const sourceUrl = BRITISH_COUNCIL_CHINA_OSR_GUIDE;
const snapshotFile = path.join(DATA_DIR, 'china-osr.json');
const reportFile = path.join(REPORT_DIR, 'china-osr-scan.json');

async function writeReport(report: object): Promise<void> {
  await fs.mkdir(REPORT_DIR, { recursive: true });
  await fs.writeFile(reportFile, `${JSON.stringify(report, null, 2)}\n`);
}

function reportError(message: string): void {
  const escaped = message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  console.error(process.env.GITHUB_ACTIONS === 'true' ? `::error::${escaped}` : message);
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { html: { type: 'string' }, write: { type: 'boolean' } } });
  const [html, data, previousJson, historical, recoveryJson] = await Promise.all([
    values.html ? fs.readFile(values.html, 'utf8') : fetchText(sourceUrl).then(({ body }) => body),
    fs.readFile(path.join(DATA_DIR, 'centres.all.json'), 'utf8'),
    fs.readFile(snapshotFile, 'utf8'),
    readCentreHistory(path.join(REPO_ROOT, 'data', 'centre-history.json')),
    fs.readFile(path.join(DATA_DIR, 'china-full-test-recovery.json'), 'utf8'),
  ]);
  const { centres } = JSON.parse(data) as CentreDataset;
  const previous = JSON.parse(previousJson) as ChinaOsrSnapshot;
  const recovery = JSON.parse(recoveryJson) as ChinaFullTestRecovery;
  const generatedAt = new Date().toISOString();
  let scan: ReturnType<typeof scanChinaOsrVenues>;
  try {
    scan = scanChinaOsrVenues(html, applyChinaFullTestRecovery(centres, recovery), preRemovalChinaCentres(historical));
  } catch (error) {
    if (!(error instanceof ChinaOsrVenueListMoved) || !previous.records.length || !previous.generatedAt) throw error;
    await writeReport({
      sourceUrl, generatedAt, changed: false, status: 'retained', reason: error.message,
      retainedRecords: previous.records.length, snapshotGeneratedAt: previous.generatedAt,
    });
    const message = `${error.message} Kept the ${previous.records.length} previously verified venues.`;
    console.warn(process.env.GITHUB_ACTIONS === 'true' ? `::warning::${message}` : message);
    return;
  }
  const changed = JSON.stringify(scan.records) !== JSON.stringify(previous.records);
  await writeReport({ sourceUrl, generatedAt, changed, ...scan });

  if (changed && values.write) {
    const temporary = `${snapshotFile}.${process.pid}.tmp`;
    const snapshot: ChinaOsrSnapshot = { generatedAt, records: scan.records };
    await fs.writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`);
    await fs.rename(temporary, snapshotFile);
  }

  console.log(`China OSR: scanned ${scan.venuesScanned}, verified ${scan.records.length}, flagged ${scan.issues.length}.`);
  const review = scan.issues.map(({ venue, message }) => `${venue.sourceName}: ${message}`);
  const output = process.env.GITHUB_OUTPUT;
  if (output) {
    await fs.appendFile(output, `review=${JSON.stringify(review)}\n`);
  } else {
    for (const message of review) reportError(message);
    if (review.length) process.exitCode = 1;
  }
}

main().catch(async (error: Error) => {
  reportError(error.message);
  process.exitCode = 1;
  await writeReport({ sourceUrl, generatedAt: new Date().toISOString(), error: error.message });
});
