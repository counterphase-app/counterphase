/** `counterphase learning`: whether what was learnt improved the order. Only reads, also while the server runs. */
import { openDatabaseForReading, openTable } from '../database.mjs';
import { CounterphaseError } from '../errors.mjs';
import { describeChecks, pickChecks } from '../modules/ai/daily-check.mjs';

export const usage = 'counterphase learning           Show if what Counterphase learnt improves your order. Stays on this computer';

/** @param {{ argv: string[], dataDir: string, print?: (text: string) => void }} options */
export async function run({ argv, dataDir, print = console.log }) {
  if (argv.length) {
    if (!['-h', '--help'].includes(argv[0])) throw new CounterphaseError(`This command takes no options.\n\nUsage:\n  ${usage}`, 'usage');
    return print(`Usage:\n  ${usage}`);
  }
  const db = await openDatabaseForReading(dataDir);
  const checks = db ? pickChecks(Object.fromEntries(openTable(db, 'ai_state').read())) : {};
  db?.close();
  return print(Object.values(checks).some(({ places }) => places) ? describeChecks(checks) : 'There is no daily check yet. Counterphase makes one each day that you open it.');
}
