/**
 * `counterphase phone`: the iPhone connection from a terminal. An approved agent may read its state. Only a person at a real
 * terminal can change it or see the pairing code, because the code holds the key and must not reach an agent.
 */
import { setTimeout as delay } from 'node:timers/promises';

import { SERVER_API } from '../../src/adapter/serverAdapter.js';
import { CounterphaseError } from '../errors.mjs';
import { AGENT_HEADER } from '../live-server.mjs';
import { qrForTerminal } from '../phone/qr-code.mjs';
import { createTerminal, SetupInterrupted } from '../setup-terminal.mjs';
import { sayHello } from './open.mjs';
import { isPersonHere } from './person.mjs';
import { readRunningServer } from './running-server.mjs';

export const usage = 'counterphase phone [what]       on, code, off, unpair or status: your iPhone';

const ACTIONS = ['status', 'on', 'code', 'off', 'unpair'];
const IN_BROWSER = 'This needs a real terminal window, because the pairing code must stay private.';
/** A separate screen, so that the code is not left in the scroll history. */
const PRIVATE_SCREEN = '\x1b[?1049h\x1b[2J\x1b[H';
const LEAVE_PRIVATE_SCREEN = '\x1b[2J\x1b[?1049l';

/** @param {{ argv: string[], dataDir: string, env?: NodeJS.ProcessEnv, terminal?: ReturnType<typeof createTerminal> }} options */
export async function run({ argv, dataDir, env = process.env, terminal = createTerminal() }) {
  const [action = 'status', ...rest] = argv;
  if (rest.length || !ACTIONS.includes(action)) {
    const help = argv.length === 1 && ['-h', '--help'].includes(action);
    (help ? console.log : console.error)(`Usage:\n  ${usage}`);
    if (!help) process.exitCode = 2;
    return;
  }
  if (action !== 'status' && !isPersonHere(terminal.isWindow, env)) throw new CounterphaseError(IN_BROWSER, 'needs_terminal');

  const running = await readRunningServer(dataDir);
  if (!running) throw new CounterphaseError('Counterphase is not running. Your iPhone gets nothing new until you start it.', 'not_running');
  // An agent asks for the state as itself, and hears it once it is approved.
  const isHere = isPersonHere(terminal.isWindow, env);
  const token = isHere ? await running.phoneToken() : running.token;
  const key = isHere ? null : await sayHello({ dataDir });
  const call = async (path, payload) => {
    const origin = `http://127.0.0.1:${running.port}`;
    const response = await fetch(origin + path, {
      method: payload ? 'POST' : 'GET',
      headers: { [SERVER_API.tokenHeader]: token, ...(key ? { [AGENT_HEADER]: key } : {}), ...(payload ? { Origin: origin, 'Content-Type': 'application/json' } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      redirect: 'error',
    });
    const body = await response.json();
    if (!response.ok) throw new CounterphaseError(body.message || 'The server could not do that.', body.code || 'unexpected');
    return body;
  };
  try {
    if (action === 'on') await turnOn({ call, terminal });
    else if (action === 'code') await showCode({ call, terminal });
    else if (action === 'unpair') {
      terminal.print('All iPhones lose the connection and must scan a new code. Choices still waiting on an iPhone are lost.');
      if ((await terminal.ask('Type unpair to continue: ')).toLowerCase() !== 'unpair') return terminal.print('Nothing was changed.');
      await call('/api/phone/unpair', {});
      terminal.print('Unpaired. The old key no longer works, and the connection is off.');
    } else printStatus(await call(...(action === 'off' ? ['/api/phone/stop', {}] : ['/api/phone/status'])));
  } catch (err) {
    if (!(err instanceof SetupInterrupted)) throw err;
    terminal.print('\nNothing more was changed.');
  }
}

function printStatus({ state, message, devices }) {
  console.log(`iPhone: ${message}`);
  for (const { name, connected, lastSeen } of devices) {
    console.log(`  ${printable(name)}: ${connected ? 'connected now' : `last connected ${new Date(lastSeen).toLocaleString('en-GB')}`}`);
  }
  if (state === 'off') console.log('There is no iPhone app yet. To turn the connection on for testing, run: counterphase phone on');
  else console.log('New items reach it only while this computer is awake and Counterphase is running.');
}

async function turnOn({ call, terminal }) {
  const { addresses, state } = await call('/api/phone/status');
  if (state === 'off' || state === 'problem') {
    if (!addresses.length) throw new CounterphaseError('This computer has no private network connection now. Connect it to your Wi-Fi or to Tailscale.', 'unavailable');
    terminal.print('How should your iPhone reach this computer?');
    for (const [index, { label, host, kind }] of addresses.entries()) {
      terminal.print(`  ${index + 1}. ${label} (${host})${kind === 'tailscale' ? ', also away from home' : ''}`);
    }
    const chosen = addresses[Number((await terminal.ask('Number [1]: ')) || 1) - 1];
    if (!chosen) return terminal.print('Nothing was changed.');
    const result = await call('/api/phone/start', { address: chosen.host });
    terminal.print(`iPhone: ${result.message}`);
    if (result.state === 'problem') return undefined;
  }
  return showCode({ call, terminal });
}

async function showCode({ call, terminal }) {
  const before = await call('/api/phone/status');
  terminal.print('On your iPhone, open Counterphase and choose “Scan QR code”.');
  terminal.print('The code works like a password. If your iPhone is paired with the Mac app, it replaces that pairing.');
  await terminal.ask('Press Enter to show the code. ');
  const { rows, hideAfterMs } = await call('/api/phone/code', {});
  const shownAt = Date.now();
  let connected = null;
  const hidden = new AbortController();
  const hide = () => hidden.abort();
  // First, so that stopping at any moment still clears the code.
  process.on('SIGINT', hide);
  process.on('SIGTERM', hide);
  try {
    process.stdout.write(`${PRIVATE_SCREEN}${qrForTerminal(rows.map((row) => [...row].map(Number)))}\n Hidden after ${hideAfterMs / 60_000} minutes or with Ctrl+C. If it does not fit, make the window larger.\n`);
    while (!connected && !hidden.signal.aborted && Date.now() - shownAt < hideAfterMs) {
      await delay(1000, undefined, { signal: hidden.signal }).catch(() => {});
      if (hidden.signal.aborted) break;
      const { devices } = await call('/api/phone/status');
      connected = devices.find((device) => device.connected && device.lastSeen >= shownAt) || null;
    }
  } finally {
    process.stdout.write(LEAVE_PRIVATE_SCREEN);
    process.off('SIGINT', hide);
    process.off('SIGTERM', hide);
  }
  if (connected) terminal.print(`Connected: ${printable(connected.name)}.`);
  else terminal.print(before.devices.length ? 'The code is hidden again.' : 'The code is hidden again. No iPhone has connected yet.');
}

/** A phone chooses its own name. It must not be able to control the terminal. */
const printable = (text) => text.replace(/\p{C}/gu, '');
