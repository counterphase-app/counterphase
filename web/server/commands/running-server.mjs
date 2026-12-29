/** Find and stop the server of a data folder, and tell an installed version from a source folder. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CounterphaseError } from '../errors.mjs';
import { CONTROL_ACCOUNTS_PATH, CONTROL_HEADER, CONTROL_PHONE_PATH, CONTROL_SESSION_PATH, CONTROL_STOP_PATH, HOST } from '../live-server.mjs';

/** For modules in <root>/versions/<version>/web/server/commands. Returns <root>, or null when not installed. */
export async function findInstallRoot(moduleUrl) {
  const versions = path.resolve(path.dirname(await fs.realpath(fileURLToPath(moduleUrl))), '../../../..');
  const root = path.dirname(versions);
  if (path.basename(versions) !== 'versions') return null;
  return fs.access(path.join(root, 'install.json')).then(() => root, () => null);
}

/** The version that is in use, or null in a plugin or source folder. @returns {Promise<string | null>} */
export async function readInstalledVersion() {
  if (!(await findInstallRoot(import.meta.url))) return null;
  return path.basename(path.resolve(path.dirname(await fs.realpath(fileURLToPath(import.meta.url))), '../../..'));
}

/**
 * Only a server that accepts the control token from its own file counts, so a reused process number
 * is never mistaken for Counterphase.
 */
export async function readRunningServer(dataDir) {
  let details;
  try {
    details = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
  } catch {
    return null;
  }
  if (!Number.isInteger(details?.port) || !Number.isInteger(details.pid)) return null;
  try {
    const control = (route) => fetch(`http://${HOST}:${details.port}${route}`, {
      method: 'POST', headers: { [CONTROL_HEADER]: details.controlToken }, redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    const response = await control(CONTROL_SESSION_PATH);
    const { token } = await response.json();
    if (!response.ok || !token) return null;
    return { pid: details.pid, port: details.port, switchedFromPort: details.switchedFromPort, token, terminalToken: async () => (await (await control(CONTROL_ACCOUNTS_PATH)).json()).token, phoneToken: async () => (await (await control(CONTROL_PHONE_PATH)).json()).token, stop: async () => (await control(CONTROL_STOP_PATH)).ok };
  } catch (err) {
    if (err.name === 'TimeoutError') throw new CounterphaseError('Counterphase is running but isn’t responding. Restart it and try again.', 'busy');
    return null;
  }
}

/** Returns false when nothing was running. */
export async function stopRunningServer(dataDir, { timeoutMs = 20_000 } = {}) {
  const running = await readRunningServer(dataDir);
  if (!running) return false;
  await running.stop();
  for (const end = Date.now() + timeoutMs; Date.now() < end; await delay(100)) if (!isAlive(running.pid)) return true;
  throw new CounterphaseError('Counterphase did not stop in time. Stop it and try again.', 'busy');
}

/** @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]   `signal` ends the waiting early */
export async function waitForRunningServer(dataDir, { timeoutMs = 30_000, signal } = {}) {
  for (const end = Date.now() + timeoutMs; Date.now() < end && !signal?.aborted; await delay(200)) {
    const running = await readRunningServer(dataDir);
    if (running) return running;
  }
  throw new CounterphaseError('Counterphase did not start in time.', 'not_started');
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
