/**
 * `counterphase resort`: sort Feed and Mail again once, with the current preferences. While Counterphase runs it starts
 * now, as Settings › Re-sort Feed and Mail does. While it is stopped it is noted in the data folder and happens once at
 * the next start. Usual allowance, provider limits and privacy rules apply. See docs/RESORT-ON-UPGRADE.md.
 */
import fs from 'node:fs/promises';

import { SERVER_API } from '../../src/adapter/serverAdapter.js';
import { commandFor } from '../command-words.mjs';
import { CounterphaseError } from '../errors.mjs';
import { HOST } from '../live-server.mjs';
import { requestResort } from '../modules/ai/resort-upgrade.mjs';
import { createTerminal } from '../setup-terminal.mjs';
import { isPersonHere } from './person.mjs';
import { readRunningServer } from './running-server.mjs';

export const usage = 'counterphase resort             Sort Feed and Mail again once, with your current preferences';

/** @param {{ argv: string[], dataDir: string, print?: (text: string) => void, now?: () => number, terminal?: { isWindow: boolean }, env?: NodeJS.ProcessEnv }} options */
export async function run({ argv, dataDir, print = console.log, now = Date.now, terminal = createTerminal(), env = process.env }) {
  if (argv.length) {
    if (!['-h', '--help'].includes(argv[0])) throw new CounterphaseError(`This command takes no options.\n\nUsage:\n  ${usage}`, 'usage');
    return print(`Usage:\n  ${usage}`);
  }
  if (!(await fs.stat(dataDir).then((stat) => stat.isDirectory(), () => false))) {
    throw new CounterphaseError(`There is no Counterphase data in ${dataDir}.`, 'not_found');
  }
  // Sorting again is paid work, now or at the next start, so only the person starts it, never an agent that runs this command.
  if (!isPersonHere(terminal.isWindow, env)) {
    throw new CounterphaseError(`Only you can start sorting again, because it uses your AI allowance. Use Settings in Counterphase, or open a terminal window yourself and run: ${commandFor('resort')}\nNothing was sorted again.`, 'needs_terminal');
  }
  const running = await readRunningServer(dataDir);
  if (!running) {
    await requestResort(dataDir, now());
    return print('Counterphase will sort Feed and Mail again once when it next starts.');
  }
  const origin = `http://${HOST}:${running.port}`;
  const response = await fetch(`${origin}/api/ai/resort`, {
    method: 'POST',
    headers: { [SERVER_API.tokenHeader]: await running.terminalToken(), Origin: origin, 'Content-Type': 'application/json' },
    body: '{}', redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new CounterphaseError(answer.message || 'Counterphase could not start sorting again.', answer.code || 'unavailable');
  return print('Sorting Feed and Mail again now. Counterphase shows how many are sorted as it goes.');
}
