/** Local browser setup. Keep browser capabilities and credentials out of the agent output. */
import { setTimeout as delay } from 'node:timers/promises';
import { isWsl, openLiveReaderUrl } from '../../live-reader.mjs';
import { SERVER_API } from '../../src/adapter/serverAdapter.js';
import { CounterphaseError } from '../errors.mjs';
import { AGENT_HEADER, HOST } from '../live-server.mjs';
import { PARTS } from '../setup-parts.mjs';
import { openPage, sayHello, startInBackground } from './open.mjs';
import { isPersonHere } from './person.mjs';
import { readRunningServer } from './running-server.mjs';

export const usage = 'counterphase agent-setup <discover|prepare|status|wait|open>   Resume browser setup';

/**
 * What the agent shows once the server runs and again when the setup ends. Chosen here, so that no model has to work out
 * which system this is.
 * @param {{ platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, readOsRelease?: () => string }} [computer]
 * @returns {string[]}
 */
export function closingLines({ platform = process.platform, env = process.env, readOsRelease } = {}) {
  return [
    '  ✓ Counterphase is installed',
    `  ✓ Server running on this ${platform === 'darwin' ? 'Mac' : 'computer'}`,
    '',
    ...(isWsl({ platform, env, readOsRelease })
      ? ['  WSL usually stops a little while after you close its last window,', '  and Counterphase stops with it. Ask me any time:']
      : ['  Counterphase keeps running in the background, also after you close', '  this window. Ask me any time:']),
    '    "Open Counterphase"',
    '    "Stop Counterphase"',
    '    "Update Counterphase"',
  ];
}

export async function run({ argv, dataDir, script, openFn = openLiveReaderUrl, isTerminal = Boolean(process.stdout.isTTY), env = process.env }) {
  // Agents read JSON. A person who types it without a step reads how to use it.
  if (isPersonHere(isTerminal, env) && (!argv.length || ['-h', '--help'].includes(argv[0]))) {
    console.log(`Usage:\n  ${usage}`);
    if (!argv.length) process.exitCode = 2;
    return;
  }
  try {
    console.log(JSON.stringify(await orchestrate({ argv, dataDir, script, openFn })));
  } catch (error) {
    console.log(JSON.stringify({ ok: false, state: error instanceof CounterphaseError ? error.code : 'unavailable' }));
    process.exitCode = 1;
  }
}

export async function orchestrate({ argv, dataDir, script, openFn = openLiveReaderUrl, computer }) {
  const [action, selection, ...flags] = argv;
  const badUsage = () => new CounterphaseError(usage, 'usage');
  if (!['discover', 'prepare', 'status', 'wait', 'open'].includes(action)) throw badUsage();
  if (action !== 'prepare' && argv.length !== 1) throw badUsage();
  let proposal;
  if (action === 'prepare') {
    const sources = selection === 'none' ? [] : selection?.split(',');
    if (!sources || sources.some((name) => !Object.hasOwn(PARTS, name) || name === 'tasks')
        || flags.length !== 2 || !flags.includes('--confirmed')
        || !flags.some((flag) => ['--allow-host-ai', '--without-host-ai'].includes(flag))) throw badUsage();
    const host = process.env.CLAUDECODE ? (process.env.CODEX_THREAD_ID ? null : 'claude')
      : process.env.CODEX_THREAD_ID ? 'codex' : null;
    proposal = { sources, host, allowIntelligence: flags.includes('--allow-host-ai'), confirmed: true };
  }
  const starting = ['discover', 'open'].includes(action) && !(await readRunningServer(dataDir));
  if (starting) await startInBackground({ dataDir, script });
  // Who it is goes along with every question, so that the server knows whether the person approved it.
  const key = await sayHello({ dataDir });
  const read = () => request(dataDir, key);
  const withClosing = (answer) => ({ ...answer, closing: closingLines(computer) });
  // The end of the setup: `wait` and `status` carry the closing lines when the first Brief is there.
  const atEnd = (answer) => (answer.state === 'first_brief' ? withClosing(answer) : answer);
  if (action === 'wait') return atEnd(await waitForSetup(read));
  const answer = await request(dataDir, key, proposal, { reportPort: starting });
  if (action === 'open' || (action === 'prepare' && answer.state === 'waiting_for_browser')) {
    const { isOpen, url, port, switchedFromPort } = await openPage({ dataDir, script, openFn })
      .catch(() => ({ isOpen: false }));
    if (isOpen) {
      return { ...answer, browserOpened: true, ...(switchedFromPort ? { port, switchedFromPort } : {}) };
    }
    const sshTunnel = port ? `ssh -L ${port}:127.0.0.1:${port} <this-computer>` : null;
    const note = sshTunnel
      ? `No browser could be opened on this computer. This page only answers on this computer. From another one, run: ${sshTunnel}`
      : 'No browser could be opened on this computer. This page only answers on this computer.';
    return {
      ...answer,
      browserOpened: false,
      browserState: 'no_browser',
      ...(url ? { url } : {}),
      ...(port ? { port } : {}),
      ...(switchedFromPort ? { switchedFromPort } : {}),
      ...(sshTunnel ? { sshTunnel } : {}),
      note,
    };
  }
  // Decided here too: there is something to ask about only when a category has a count above zero.
  const askCategories = Boolean(answer.sources?.some(({ count }) => count > 0));
  if (action === 'discover') return answer.state === 'server_stopped' ? { ...answer, askCategories } : withClosing({ ...answer, askCategories });
  return action === 'status' ? atEnd(answer) : answer;
}

async function request(dataDir, key, proposal, { reportPort = false } = {}) {
  const running = await readRunningServer(dataDir);
  if (!running) return { ok: true, state: 'server_stopped' };
  const origin = `http://${HOST}:${running.port}`;
  const response = await fetch(`${origin}/api/start/${proposal ? 'agent-prepare' : 'agent-state'}`, {
    method: proposal ? 'POST' : 'GET',
    headers: { [SERVER_API.tokenHeader]: running.token, ...(key ? { [AGENT_HEADER]: key } : {}), ...(proposal ? { Origin: origin, 'Content-Type': 'application/json' } : {}) },
    ...(proposal ? { body: JSON.stringify(proposal) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(proposal ? 45_000 : 5000),
  });
  // After the setup only an approved agent hears how things are. The page still opens, because there the person can approve it.
  if (response.status === 409) {
    const { code, message } = await response.json();
    if (code === 'agent_not_approved') return { ok: true, state: 'waiting_for_approval', message };
  }
  if (!response.ok) throw new CounterphaseError('Setup request failed.', 'setup_unavailable');
  const answer = await response.json();
  return reportPort && Number.isInteger(running.switchedFromPort)
    ? { ...answer, port: running.port, switchedFromPort: running.switchedFromPort } : answer;
}

export async function waitForSetup(read, { timeout = 90_000, interval = 1500 } = {}) {
  const end = Date.now() + timeout;
  let answer = await read();
  while (['waiting_for_browser', 'waiting_for_finish', 'waiting_for_items'].includes(answer.state)) {
    const remaining = end - Date.now();
    if (remaining <= 0) return { ...answer, timedOut: true };
    await delay(Math.min(remaining, interval));
    answer = await read();
  }
  return answer;
}
