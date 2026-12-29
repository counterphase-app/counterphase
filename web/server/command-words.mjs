/** The command that a person can type to reach this copy of Counterphase, the way it was started. */
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));

/** An installed copy is started by its launcher, which brings its own Node. `counterphase` alone may not be on the PATH. */
export function runPrefix({ env = process.env } = {}) {
  return env.COUNTERPHASE_LAUNCHER ? `"${env.COUNTERPHASE_LAUNCHER}"` : `node "${SCRIPT}"`;
}

/** With the data folder, when it was chosen here: without it the command would reach another Counterphase. */
export function commandFor(sub, { env = process.env, platform = process.platform } = {}) {
  const folder = env.COUNTERPHASE_DATA_DIR;
  const command = `${runPrefix({ env })} ${sub}`;
  if (!folder) return command;
  return platform === 'win32' ? `$env:COUNTERPHASE_DATA_DIR="${folder}"; & ${command}` : `COUNTERPHASE_DATA_DIR="${folder}" ${command}`;
}

export const runningLine = (port) => `Counterphase is running at http://127.0.0.1:${port}/. To stop it:\n  ${commandFor('stop')}`;
