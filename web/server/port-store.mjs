/** Remembers a chosen loopback port in the data folder so restarts, MCP and open links stay on it. */
import path from 'node:path';

import { CLOSED_OFF, CounterphaseError, isRefused } from './errors.mjs';
import { ensureDataDir, JsonFile } from './storage.mjs';

export const PORT_ENV = 'COUNTERPHASE_PORT';
export const STANDARD_PORT = 4187;
export const PORT_FILE = 'port.json';
export const PORT_FORMAT = 'counterphase-port-1';
const FALLBACK_SPAN = 20;

/** Visible lines kept in one place for Comms. */
export const PORT_WORDS = Object.freeze({
  switched: (from, to) => `Port ${from} is in use, so Counterphase is at http://127.0.0.1:${to}/ from now on.`,
  refused: () => `Counterphase may not open a page on this computer from here.\n${CLOSED_OFF}`,
  unavailable: (port, code) => `Could not use port ${port} (${code}). Try --port 0.`,
});

/** @param {NodeJS.ProcessEnv} [env] */
export function resolveDefaultPort(env = process.env) {
  const raw = env[PORT_ENV] || '';
  if (!/^\d{1,5}$/.test(raw)) return STANDARD_PORT;
  const parsed = Number(raw);
  return parsed <= 65535 ? parsed : STANDARD_PORT;
}

const isUsablePort = (value) => Number.isInteger(value) && value >= 1024 && value <= 65535;

function portFile(dataDir) {
  return new JsonFile(path.join(dataDir, PORT_FILE), {
    validate: (value) => value?.format === PORT_FORMAT && isUsablePort(value.port),
  });
}

/** @param {string} dataDir @returns {Promise<number | null>} */
export async function readSavedPort(dataDir) {
  const saved = await portFile(dataDir).read();
  return saved ? saved.port : null;
}

/** @param {string} dataDir @param {number} port */
export async function savePort(dataDir, port) {
  if (!isUsablePort(port)) return;
  await ensureDataDir(dataDir);
  await portFile(dataDir).write({ format: PORT_FORMAT, port });
}

function portError(err, attempted) {
  if (isRefused(err) && attempted > 1023) {
    return new CounterphaseError(PORT_WORDS.refused(), 'port_unavailable');
  }
  return new CounterphaseError(PORT_WORDS.unavailable(attempted, err.code), 'port_unavailable');
}

/**
 * Listen on an explicit port, the saved port, or the default port; if the default or saved port
 * is taken, pick a free port, save it, and emit a single-line notice via `onWarning`.
 *
 * @param {{
 *   live: { listen: (port: number) => Promise<number> },
 *   dataDir: string,
 *   port?: number,
 *   defaultPort?: number,
 *   onWarning?: (message: string) => void,
 * }} options
 * @returns {Promise<{ port: number, switchedFromPort: number | null }>}
 */
export async function pickAndListen({ live, dataDir, port, defaultPort = resolveDefaultPort(), onWarning = () => {} }) {
  if (port !== undefined) {
    try {
      return { port: await live.listen(port), switchedFromPort: null };
    } catch (err) {
      throw portError(err, port);
    }
  }
  if (defaultPort === 0) {
    try {
      return { port: await live.listen(0), switchedFromPort: null };
    } catch (err) {
      throw portError(err, 0);
    }
  }

  const saved = await readSavedPort(dataDir);
  const preferred = saved ?? defaultPort;
  try {
    const bound = await live.listen(preferred);
    // Keep non-standard defaults (such as trial port 4287) saved so later direct starts stay on them.
    if (!saved && preferred !== STANDARD_PORT) await savePort(dataDir, bound);
    return { port: bound, switchedFromPort: null };
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw portError(err, preferred);
  }

  let bound = null;
  for (let offset = 1; offset <= FALLBACK_SPAN; offset += 1) {
    const candidate = preferred + offset;
    if (candidate > 65535) break;
    try {
      bound = await live.listen(candidate);
      break;
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw portError(err, candidate);
    }
  }
  if (bound === null) {
    try {
      bound = await live.listen(0);
    } catch (err) {
      throw portError(err, 0);
    }
  }
  await savePort(dataDir, bound);
  onWarning(PORT_WORDS.switched(preferred, bound));
  return { port: bound, switchedFromPort: preferred };
}
