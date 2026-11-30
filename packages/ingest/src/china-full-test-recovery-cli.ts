import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import type { CentreDataset } from '@ielts-map/core';
import type { ChinaFullTestRecovery } from '@ielts-map/core/china-osr';
import { readCentreHistory } from './centre-history.ts';
import { BC_CHINA_FEES, NEEA_ADMISSION_REGISTER, preRemovalChinaCentres, recoverChinaFullTestCentres } from './china-full-test-recovery.ts';
import { DATA_DIR, REPO_ROOT } from './config.ts';
import { fetchText } from './fetcher.ts';

const snapshotFile = path.join(DATA_DIR, 'china-full-test-recovery.json');
const exec = promisify(execFile);

async function readAdmissionRegister(): Promise<string> {
  const proxy = process.env.NEEA_HTTPS_PROXY;
  if (!proxy) return (await fetchText(NEEA_ADMISSION_REGISTER)).body;

  try {
    const { stdout } = await exec('curl', [
      '--disable', '--fail', '--silent', '--show-error', '--proto', '=https',
      '--retry', '2', '--retry-max-time', '45', '--connect-timeout', '10', '--max-time', '25',
      '--noproxy', '', NEEA_ADMISSION_REGISTER,
    ], {
      // Scope the proxy to this one request. Keep credentials out of the command arguments.
      env: { ...process.env, HTTPS_PROXY: proxy, https_proxy: proxy },
      maxBuffer: 2 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new Error(`Could not fetch the NEEA register through the configured proxy (curl code ${code ?? 'unknown'}).`);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: {
    html: { type: 'string' }, fees: { type: 'string' }, write: { type: 'boolean' },
  } });
  const [index, fees, data, previousJson, history] = await Promise.all([
    values.html ? fs.readFile(values.html, 'utf8') : readAdmissionRegister(),
    values.fees ? fs.readFile(values.fees, 'utf8') : fetchText(BC_CHINA_FEES).then(({ body }) => body),
    fs.readFile(path.join(DATA_DIR, 'centres.all.json'), 'utf8'),
    fs.readFile(snapshotFile, 'utf8'),
    readCentreHistory(path.join(REPO_ROOT, 'data', 'centre-history.json')),
  ]);
  const active = (JSON.parse(data) as CentreDataset).centres;
  const previous = JSON.parse(previousJson) as ChinaFullTestRecovery;
  const historical = preRemovalChinaCentres(history);
  if (!historical.length) throw new Error('The pre-removal British Council China archive is missing.');
  const now = new Date().toISOString();
  const candidate = recoverChinaFullTestCentres(index, fees, active, historical, previous.generatedAt ?? now);
  const changed = JSON.stringify(candidate) !== JSON.stringify(previous.centres);
  if (changed && values.write) {
    const centres = recoverChinaFullTestCentres(index, fees, active, historical, now);
    const temporary = `${snapshotFile}.${process.pid}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify({ generatedAt: now, centres }, null, 2)}\n`);
    await fs.rename(temporary, snapshotFile);
  }
  console.log(`NEEA China recovery: ${candidate.length} historical venues corroborated; snapshot ${changed ? 'changed' : 'unchanged'}.`);
  if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
