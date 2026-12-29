/** `counterphase stop`: stop the server of this data folder, and no other. */
import { CounterphaseError } from '../errors.mjs';
import { stopRunningServer } from './running-server.mjs';

export const usage = 'counterphase stop               Stop Counterphase';

export const STOP_WORDS = Object.freeze({
  stopped: 'Counterphase has stopped.',
  notRunning: 'Counterphase is not running.',
});

/**
 * `running.json` holds the process number and a key that only that server accepts. It is asked to stop only after it
 * accepted the key, so a number that another program has since been given is never touched.
 * @param {{ argv: string[], dataDir: string }} options
 */
export async function run({ argv, dataDir }) {
  if (argv.length) throw new CounterphaseError(`This command takes no options.\n\nUsage:\n  ${usage}`, 'usage');
  console.log((await stopRunningServer(dataDir)) ? STOP_WORDS.stopped : STOP_WORDS.notRunning);
}
