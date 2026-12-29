/**
 * `counterphase open`: start Counterphase in the background when it is not running, open it in the browser, and end.
 * So an agent needs no command that stays open, and the page stays when the agent is gone.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { isWsl, openLiveReaderUrl } from '../../live-reader.mjs';
import { runningLine } from '../command-words.mjs';
import { whoIsThis } from '../agents/programs.mjs';
import { CLOSED_OFF, CounterphaseError } from '../errors.mjs';
import { AGENT_HEADER, CONTROL_HEADER, CONTROL_LAUNCH_PATH, HOST } from '../live-server.mjs';
import { createServerClient } from '../mcp/client.mjs';
import { PORT_WORDS } from '../port-store.mjs';
import { SetupInterrupted } from '../setup-terminal.mjs';
import { ensureDataDir } from '../storage.mjs';
import { readRunningServer, stopRunningServer, waitForRunningServer } from './running-server.mjs';

export const usage = 'counterphase open               Start Counterphase in the background and open it in your browser';

/** Visible lines kept in one place for Comms. */
export const OPEN_WORDS = Object.freeze({
  usageDetail: [
    'Usage:',
    '  counterphase open   Start Counterphase in the background and open it',
    '  --no-open           Print a one-time link instead of opening',
    '  --verbose           Show extra background status details',
  ].join('\n'),
  openedQuiet: 'Counterphase is open in the browser.',
  openedVerbose: [
    'Counterphase is open in the browser. It keeps running in the',
    'background until this computer restarts. Run the same command to open',
    'it again.',
  ].join('\n'),
  openedVerboseWsl: [
    'Counterphase is open in the browser. It runs while WSL runs, and WSL',
    'usually stops a little while after you close its last window. Run the',
    'same command to open it again.',
  ].join('\n'),
  browserFailed: 'No browser could be opened on this computer.',
  localOnlyNote: (port) => [
    'This page only answers on this computer. From another one, run:',
    `  ssh -L ${port}:127.0.0.1:${port} <this-computer>`,
  ].join('\n'),
  oneTimeLink: (url) => `Open this link within 5 minutes. It works once:\n${url}`,
  notStarted: 'Counterphase could not start.',
  noLink: 'Counterphase is running but gave no link. Try again.',
});

/** @param {{ argv: string[], dataDir: string, script: string, openFn?: typeof openLiveReaderUrl }} options */
export async function run({ argv, dataDir, script, openFn = openLiveReaderUrl }) {
  const noOpen = argv.includes('--no-open');
  const verbose = argv.includes('--verbose') || argv.includes('-v');
  if (argv.some((one) => !['--no-open', '--verbose', '-v'].includes(one))) throw new CounterphaseError(OPEN_WORDS.usageDetail, 'usage');
  const { isOpen, url, port, switchedFromPort } = await openPage({ dataDir, script, openFn: noOpen ? null : openFn });
  if (switchedFromPort) console.log(PORT_WORDS.switched(switchedFromPort, port));
  if (isOpen) {
    console.log(verbose ? OPEN_WORDS[isWsl() ? 'openedVerboseWsl' : 'openedVerbose'] : OPEN_WORDS.openedQuiet);
    return console.log(runningLine(port));
  }
  if (!noOpen) {
    console.error(OPEN_WORDS.browserFailed);
    if (port) console.error(OPEN_WORDS.localOnlyNote(port));
  }
  console.log(OPEN_WORDS.oneTimeLink(url));
  // A script or an agent that only wants the link gets the link. A person at a terminal also reads how to stop.
  if (!noOpen || verbose || process.stdout.isTTY) console.log(runningLine(port));
}

/**
 * @param {{ dataDir: string, script: string, openFn: typeof openLiveReaderUrl | null }} options
 * @returns {Promise<{ isOpen: boolean, url: string, port: number, switchedFromPort: number | null }>}
 */
export async function openPage({ dataDir, script, openFn }) {
  // Ctrl+C before the page is there leaves nothing behind: no temporary folder, and no server that this call started.
  const stopped = new AbortController();
  const interrupt = () => stopped.abort();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, interrupt);
  let started = false;
  const check = () => {
    if (stopped.signal.aborted) throw new SetupInterrupted();
  };
  try {
    if (!(await readRunningServer(dataDir))) {
      await startInBackground({ dataDir, script, signal: stopped.signal });
      started = true;
    }
    check();
    const key = await sayHello({ dataDir });
    const { url, port, switchedFromPort } = await askForLink(dataDir, key);
    check();
    return {
      isOpen: Boolean(openFn && (await openFn(url)).ok),
      url,
      port,
      switchedFromPort: started && Number.isInteger(switchedFromPort) ? switchedFromPort : null,
    };
  } catch (err) {
    if (!stopped.signal.aborted) throw err;
    if (started) await stopRunningServer(dataDir);
    throw new SetupInterrupted();
  } finally {
    for (const signal of signals) process.off(signal, interrupt);
  }
}

/**
 * An agent that opens the page says who it is, so the person can let it in there. The link then carries which one it was. A person who does it themselves is nobody
 * new. What it came to do does not depend on it.
 * @param {{ dataDir: string, hasSuggested?: boolean }} options   `hasSuggested`: an open page then looks at it at once
 * @returns {Promise<string | null>} its key
 */
export async function sayHello({ dataDir, hasSuggested = false }) {
  const who = whoIsThis({});
  const client = createServerClient({ dataDir, startCommand: '', whoIsIt: () => who });
  if (hasSuggested) await client.tellSuggested().catch(() => {});
  return who ? client.introduce().catch(() => null) : null;
}

export function requireDesktopSession() {
  if (process.platform === 'darwin' && (process.env.SSH_CONNECTION || process.env.SSH_CLIENT || process.env.SSH_TTY)) {
    throw new CounterphaseError('Start Counterphase in Terminal on the Mac so it can use the login Keychain. An SSH session cannot start it with that access.', 'mac_login_required');
  }
}

export async function startInBackground({ dataDir, script, signal }) {
  requireDesktopSession();
  await ensureDataDir(dataDir);
  // What goes wrong is said in the words of the server itself.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-start-'));
  const file = path.join(dir, 'problem.txt');
  const problem = await fs.open(file, 'w', 0o600);
  const waiting = new AbortController();
  const endWaiting = () => waiting.abort();
  signal?.addEventListener('abort', endWaiting);
  if (signal?.aborted) endWaiting();
  let server;
  try {
    server = spawn(process.execPath, [script, 'serve', '--no-open'], { detached: true, windowsHide: true, stdio: ['ignore', 'ignore', problem.fd] });
    const ended = new Promise((_resolve, reject) => {
      const stop = () => reject(new CounterphaseError(OPEN_WORDS.notStarted, 'not_started'));
      server.once('error', stop);
      server.once('exit', stop);
    });
    ended.catch(() => {});
    await Promise.race([waitForRunningServer(dataDir, { signal: waiting.signal }), ended]);
    server.removeAllListeners();
    server.unref();
  } catch (err) {
    if (signal?.aborted) {
      // Our own child, which may not yet have written where it listens.
      await endChild(server, dataDir);
      throw new SetupInterrupted();
    }
    const said = (await fs.readFile(file, 'utf8')).trim();
    throw new CounterphaseError(said || `${err.message}\n${CLOSED_OFF}`, 'not_started');
  } finally {
    signal?.removeEventListener('abort', endWaiting);
    waiting.abort();
    await problem.close();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function endChild(server, dataDir) {
  if (!server?.pid) return;
  if (server.exitCode === null && server.signalCode === null) {
    const ended = new Promise((resolve) => server.once('exit', resolve));
    server.kill('SIGTERM');
    await ended;
  }
  const file = path.join(dataDir, 'running.json');
  const left = await fs.readFile(file, 'utf8').then(JSON.parse).catch(() => null);
  if (left?.pid === server.pid) await fs.rm(file, { force: true });
}

async function askForLink(dataDir, key) {
  const { port, controlToken, switchedFromPort } = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
  const response = await fetch(`http://${HOST}:${port}${CONTROL_LAUNCH_PATH}`, { method: 'POST', headers: { [CONTROL_HEADER]: controlToken, ...(key ? { [AGENT_HEADER]: key } : {}) }, redirect: 'error', signal: AbortSignal.timeout(5000) });
  const { url } = await response.json();
  if (!response.ok || typeof url !== 'string') throw new CounterphaseError(OPEN_WORDS.noLink, 'busy');
  return { url, port, switchedFromPort };
}
