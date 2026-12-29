/** `counterphase status` and `counterphase version`: what runs here, which version, and where the data is. */
import fs from 'node:fs/promises';

import { CounterphaseError } from '../errors.mjs';
import { readInstalledVersion, readRunningServer } from './running-server.mjs';

export const usage = 'counterphase status             Show if it is running, its version and data folder';

/** An installed copy is named by its folder. A source folder has the version that the next release gets. */
export async function readVersion() {
  return (await readInstalledVersion()) ?? fs.readFile(new URL('../../../packaging/VERSION', import.meta.url), 'utf8').then((text) => text.trim(), () => 'unknown');
}

/** @param {{ argv: string[], dataDir: string }} options */
export async function run({ argv, dataDir }) {
  if (argv.length) throw new CounterphaseError(`This command takes no options.\n\nUsage:\n  ${usage}`, 'usage');
  const running = await readRunningServer(dataDir);
  console.log(running ? `Counterphase is running at http://127.0.0.1:${running.port}/` : 'Counterphase is not running.');
  console.log(`Version: ${await readVersion()}\nData folder: ${dataDir}`);
}
