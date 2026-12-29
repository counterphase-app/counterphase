/** Start one server per data directory, and hand out a fresh link when it already runs. */
import fs from 'node:fs/promises';
import path from 'node:path';

import { openAgentRegister } from './agents/register.mjs';
import { createConfigFile } from './config.mjs';
import { EVENTS } from './contract.mjs';
import { openDoors } from './door.mjs';
import { CounterphaseError } from './errors.mjs';
import { DATABASE_FILE } from './database.mjs';
import { openFeedStore } from './feed-store.mjs';
import { findInstallRoot, readInstalledVersion } from './commands/running-server.mjs';
import { rotateServerLog } from './commands/service.mjs';
import { CONTROL_HEADER, CONTROL_LAUNCH_PATH, createLiveServer, HOST } from './live-server.mjs';
import { startModules } from './module-host.mjs';
import { DRAFT_MODULES } from './modules/index.mjs';
import { openRememberedBrowsers } from './remembered-browsers.mjs';
import { createRefresher } from './refresher.mjs';
import { openBackups } from './modules/keep/backups.mjs';
import { putBack } from './modules/keep/restore.mjs';
import { pickAndListen, resolveDefaultPort } from './port-store.mjs';
import { safeFetch } from './safe-fetch.mjs';
import { watchSleep } from './source-checks.mjs';
import { ensureDataDir } from './storage.mjs';

/** Tests and trials use their own (0 for any free one), so that they never take the place of a real Counterphase. */
export const DEFAULT_PORT = resolveDefaultPort();
const RUNTIME_FILE = 'running.json';
const MAINTAIN_EVERY_MS = 3_600_000;
/** On large profiles, defer the first daily-backup copy briefly so startup and first-page actions never compete with it. */
const LARGE_DB_MAINTAIN_BYTES = 64 * 1024 * 1024;
const LARGE_DB_INITIAL_MAINTAIN_DELAY_MS = 30_000;

/**
 * Other files in the place of those in use, while nothing is open. When `change` fails, or the server can't start with the
 * result, `undo` puts everything back as it was. `finish` is for when it works.
 * @typedef {{ kind: 'restore' | 'delete', change: () => Promise<void>, undo?: () => Promise<void>, finish?: () => Promise<void> }} Replacement
 * @typedef {{ kind: 'restore' | 'delete', at: number, ok: boolean, message?: string }} Outcome
 */

/**
 * @param {{
 *   dataDir: string, port?: number, fetchFn?: any, refreshInBackground?: boolean,
 *   onWarning?: (message: string) => void, modules?: import('./contract.mjs').ServerModule[],
 *   signIns?: import('./contract.mjs').ModuleContext['signIns'],
 * }} options   `signIns` is for tests, with stand-ins for Google and Microsoft
 * @returns {Promise<{ alreadyRunning: true, url: string } | {
 *   alreadyRunning: false, url: string, port: number, close: () => Promise<void>,
 * }>}
 */
export async function startServer({ dataDir, port, defaultPort, fetchFn, refreshInBackground = true, onWarning = () => {}, modules = DRAFT_MODULES, signIns, buildId, logFile }) {
  await ensureDataDir(dataDir);
  const lock = await claimRuntimeFile(dataDir);
  if (lock.url) return { alreadyRunning: true, url: lock.url };
  const resolvedLogFile = logFile || await findInstallRoot(import.meta.url).then((root) => (root ? path.join(root, 'logs', 'server.log') : null), () => null);
  if (resolvedLogFile) await rotateServerLog(resolvedLogFile, { inPlace: true }).catch(() => {});

  /** @type {ReturnType<typeof createLiveServer> | undefined} */
  let live;
  /** @type {Partial<Awaited<ReturnType<typeof openData>>> | undefined} */
  let data;
  /** @type {Outcome | null} */
  let lastReplacement = null;
  let isClosing = false;
  let replacing = Promise.resolve();
  const sleep = watchSleep();
  const open = () => openData({ dataDir, fetchFn, refreshInBackground, onWarning, modules, signIns, awakeSince: sleep.awakeSince, replaceData, lastReplacement: () => lastReplacement, logFile: resolvedLogFile });

  /** The page keeps its access, because only what is behind this server changes. @param {Replacement} what */
  function replaceData({ kind, change, undo, finish }) {
    const run = replacing.then(async () => {
      if (isClosing) return;
      await live.pause();
      await data.close();
      data = undefined;
      let failure;
      try {
        await change();
        data = await open();
        if (data.store.recoveredFiles.length || data.store.restoredAt) throw new CounterphaseError('That backup is damaged.', 'storage_read');
      } catch (err) {
        failure = err instanceof CounterphaseError ? err.message : 'That did not work.';
        await data?.close();
        data = undefined;
        await undo?.();
        data = await open();
      }
      if (!failure) await finish?.().catch(() => {});
      lastReplacement = { kind, at: Date.now(), ok: !failure, ...(failure ? { message: `${failure} ${undo ? 'Nothing was changed.' : 'Some of it may still be there. Try again.'}` } : {}) };
      live.resume(data);
      data.begin();
    });
    replacing = run.catch(() => onWarning('Counterphase could not open your data again. Stop it and start it again.'));
    return replacing;
  }

  const close = async () => {
    isClosing = true;
    await replacing;
    await live?.close();
    await data?.close();
    sleep.stop();
    await lock.release();
  };
  try {
    await putBack(dataDir);
    data = await open();
    live = createLiveServer({
      ...data,
      dataDir,
      logFile: resolvedLogFile,
      version: await readInstalledVersion(),
      ...(buildId !== undefined ? { buildId } : {}),
    });
    const { port: boundPort, switchedFromPort } = await pickAndListen({
      live,
      dataDir,
      port,
      defaultPort: defaultPort ?? resolveDefaultPort(),
      onWarning,
    });
    await lock.publish({
      pid: process.pid,
      port: boundPort,
      controlToken: live.controlToken,
      ...(switchedFromPort ? { switchedFromPort } : {}),
    });
    data.begin();
    return {
      alreadyRunning: false,
      url: live.launchUrl(),
      port: boundPort,
      ...(switchedFromPort ? { switchedFromPort } : {}),
      close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}

/**
 * Everything that works with the files in the data folder. `begin` starts what it does by itself.
 * @param {Pick<Parameters<typeof startServer>[0], 'dataDir' | 'fetchFn' | 'refreshInBackground' | 'onWarning' | 'modules' | 'signIns'> & {
 *   awakeSince: () => number, replaceData: (what: Replacement) => Promise<void>, lastReplacement: () => Outcome | null }} options
 */
async function openData({ dataDir, fetchFn, refreshInBackground, onWarning, modules, signIns, awakeSince, replaceData, lastReplacement, logFile }) {
  let refresher;
  let store;
  let features;
  let chores;
  let initialChore;
  let backups;
  let agents;
  let isClosing = false;
  let maintaining = Promise.resolve();
  const close = async () => {
    isClosing = true;
    clearTimeout(initialChore);
    clearInterval(chores);
    await refresher?.stop();
    await features?.stop();
    // Its backup is only in the queue after its first step. Started later, it would write in a folder that is being deleted.
    await maintaining;
    await backups?.flush();
    await agents?.close();
    await store?.close();
  };
  try {
    const config = createConfigFile(dataDir);
    // Read every time, so that feeds added by setup appear without a restart.
    const getAllFeeds = async () => {
      const { feeds } = await config.read();
      return features ? features.feeds(feeds) : feeds;
    };
    store = await openFeedStore({ dataDir });
    backups = await openBackups({ dataDir, store });
    agents = await openAgentRegister({ dataDir, onChange: () => store.touch() });
    const doors = openDoors(store);
    const getFeeds = async () => (await getAllFeeds()).filter(({ url, module }) => doors.person.seesSource(url, module));
    for (const file of store.recoveredFiles) {
      onWarning(`A saved file could not be read. It was kept as ${path.basename(file)} and a new one was started.`);
    }
    if (store.restoredAt) onWarning(`Counterphase continues with its copy from ${new Date(store.restoredAt).toLocaleString('en-GB')}. Later changes are missing.`);
    refresher = createRefresher({ store, getFeeds, fetchFn, awakeSince, onError: (err) => onWarning(err.message) });
    features = await startModules(modules, {
      dataDir, store, doors, getAllFeeds, readConfig: () => config.read(), getFeeds, fetchFn: fetchFn || safeFetch, now: Date.now, onWarning, awakeSince, backups, agents, replaceData, lastReplacement,
      ...(logFile ? { logFile } : {}),
      ...(signIns ? { signIns } : {}),
    });
    const maintain = async () => {
      if (!isClosing) await backups.daily().catch((err) => onWarning(err.message));
      if (!isClosing) await store.maintain().catch(() => onWarning('The daily copy of your data could not be made. Check disk space and permissions.'));
      if (!isClosing && logFile) await rotateServerLog(logFile, { inPlace: true }).catch(() => {});
    };
    return {
      store, doors, refresher, getFeeds, modules: features, backups, remembered: await openRememberedBrowsers({ dataDir }), agents, close,
      begin() {
        const start = () => { maintaining = maintain(); };
        chores = setInterval(start, MAINTAIN_EVERY_MS);
        chores.unref();
        void fs.stat(path.join(dataDir, DATABASE_FILE)).then((st) => st.size, () => 0).then((size) => {
          if (isClosing) return;
          if (size > LARGE_DB_MAINTAIN_BYTES) {
            initialChore = setTimeout(() => {
              initialChore = null;
              if (!isClosing) start();
            }, LARGE_DB_INITIAL_MAINTAIN_DELAY_MS);
            initialChore.unref();
          } else {
            start();
          }
        });
        if (!refreshInBackground) return;
        refresher.start();
        // What was switched on again should not wait for the next round.
        store.events.on(EVENTS.choicesChanged, () => void refresher.refresh().catch((err) => onWarning(err.message)));
      },
    };
  } catch (err) {
    await close();
    throw err;
  }
}

/** Two servers on one data directory would overwrite each other's state. */
async function claimRuntimeFile(dataDir) {
  const file = path.join(dataDir, RUNTIME_FILE);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await fs.writeFile(file, JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 });
      return {
        publish: (details) => fs.writeFile(file, JSON.stringify(details), { mode: 0o600 }),
        release: () => fs.rm(file, { force: true }),
      };
    } catch (err) {
      if (err.code !== 'EEXIST') {
        throw new CounterphaseError(`Could not write to the data folder (${err.code}).`, 'storage_write');
      }
    }
    const other = await readRuntimeFile(file);
    const url = other?.port ? await requestLaunchUrl(other) : null;
    if (url) return { url };
    // A server that was killed leaves the file behind. An unreadable file may still be being written.
    const isStale = other ? Boolean(other.port) || !isAlive(other.pid) : attempt > 4;
    if (isStale) await fs.rm(file, { force: true });
    else await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new CounterphaseError('Another Counterphase server is starting. Try again in a moment.', 'busy');
}

async function readRuntimeFile(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

async function requestLaunchUrl({ pid, port, controlToken }) {
  try {
    const response = await fetch(`http://${HOST}:${port}${CONTROL_LAUNCH_PATH}`, {
      method: 'POST',
      headers: { [CONTROL_HEADER]: controlToken },
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    });
    const body = await response.json();
    return response.ok && typeof body.url === 'string' ? body.url : null;
  } catch (err) {
    // Refused means gone. No answer in time means it may still be writing, so do not start a second one.
    if (err.name === 'TimeoutError' && isAlive(pid)) {
      throw new CounterphaseError('Counterphase is already running but does not answer. Stop it and try again.', 'busy');
    }
    return null;
  }
}
