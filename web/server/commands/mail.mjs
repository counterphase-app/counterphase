/** `counterphase mail`: connect an account from a terminal. The prompt for a password or private address does not show what is typed. */
import fs from 'node:fs/promises';
import path from 'node:path';

import { SERVER_API } from '../../src/adapter/serverAdapter.js';
import { ACCOUNT_ANSWERS, ACCOUNT_QUESTION } from '../../src/shared/accountQuestion.js';
import { mailHelpFor } from '../../src/shared/mailHelp.js';
import { commandFor } from '../command-words.mjs';
import { CounterphaseError } from '../errors.mjs';
import { CONTROL_ACCOUNTS_PATH, CONTROL_HEADER, HOST } from '../live-server.mjs';
import { createTerminal } from '../setup-terminal.mjs';
import { isPersonHere } from './person.mjs';

export const usage = 'counterphase mail               Connect a mail account or calendar, with a hidden prompt';

/** @param {{ argv: string[], dataDir: string, command: string, terminal?: ReturnType<typeof createTerminal>, env?: NodeJS.ProcessEnv }} options */
export async function run({ argv, dataDir, command, terminal = createTerminal(), env = process.env }) {
  if (argv.length) {
    const isHelp = argv.length === 1 && ['-h', '--help'].includes(argv[0]);
    // Arguments are not repeated, in case one of them is a password.
    if (!isHelp) throw new CounterphaseError(`This command takes no options. It asks for everything.\n\nUsage:\n  ${usage}`, 'usage');
    return terminal.print(`Usage:\n  ${usage}`);
  }
  if (!isPersonHere(terminal.isWindow, env)) {
    throw new CounterphaseError(`Only you can connect an account, because you choose whether your agent may read it. Use Settings in Counterphase, or open a terminal window yourself and run: ${commandFor('mail')}\nNothing was connected.`, 'needs_terminal');
  }
  const call = await openSession(dataDir, `${command} open`);
  const { canAdd, cannotAdd } = await call('/api/mail/accounts');
  if (!canAdd) throw new CounterphaseError(`${cannotAdd} So no mail account or calendar can be added.`, 'unavailable');

  const choice = await terminal.ask('Connect 1) a mail account or 2) a calendar? [1]: ');
  const type = choice === '2' ? 'calendar' : 'mail';
  const ai = await askAboutAi(terminal, type);
  if (type === 'calendar') {
    terminal.print('Use the private address for subscribing, from the sharing settings of your calendar. Counterphase changes nothing there.');
    const url = withoutPasteMarks(await terminal.askHidden('Private address (hidden): '));
    const label = await terminal.ask('Name in Counterphase [Calendar]: ');
    terminal.print('Checking…');
    await call('/api/mail/accounts', { type, ai, url, label });
    return terminal.print('Connected. The next two weeks are in Counterphase now.');
  }
  terminal.print('Counterphase reads your mailbox and applies changes you make in Mail. If your mail service requires an app password, create one in your account settings.');
  const address = await terminal.ask('Email address: ');
  const help = mailHelpFor(address);
  if (help) terminal.print([help.intro, ...help.steps.map(({ text, href }) => `${text}:\n  ${href}`)].join('\n'));
  const host = await terminal.ask('IMAP server [found from the address]: ');
  const password = withoutPasteMarks(await terminal.askHidden('App password (hidden): '));
  terminal.print('Checking…');
  await call('/api/mail/accounts', { type, ai, address, host, password });
  return terminal.print('Mail account connected.');
}

/** Asks until there is an answer. Enter alone is none. */
async function askAboutAi(terminal, type) {
  const answers = ACCOUNT_ANSWERS[type];
  terminal.print(`\n${ACCOUNT_QUESTION}`);
  answers.forEach(({ label, text }, index) => terminal.print(`  ${index + 1}) ${label}. ${text}`));
  for (;;) {
    const answer = answers[Number(await terminal.ask('Type 1 or 2: ')) - 1];
    if (answer) return answer.value;
  }
}

/** Terminals can wrap pasted text in escape sequences. */
const withoutPasteMarks = (text) => text.replace(/^\u001b\[200~|\u001b\[201~$/g, '').trim();

/** Talk to the running server as the person, for the accounts only. */
async function openSession(dataDir, startCommand) {
  const notRunning = () => new CounterphaseError(`Counterphase is not running. Start it first with: ${startCommand}`, 'not_running');
  let origin;
  let token;
  try {
    const { port, controlToken } = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
    if (!Number.isInteger(port) || typeof controlToken !== 'string') throw notRunning();
    origin = `http://${HOST}:${port}`;
    const response = await fetch(origin + CONTROL_ACCOUNTS_PATH, { method: 'POST', headers: { [CONTROL_HEADER]: controlToken }, redirect: 'error' });
    ({ token } = await response.json());
  } catch {
    throw notRunning();
  }
  if (typeof token !== 'string') throw notRunning();

  return async (pathname, payload) => {
    let response;
    let body;
    try {
      response = await fetch(origin + pathname, {
        method: payload ? 'POST' : 'GET',
        redirect: 'error',
        headers: { [SERVER_API.tokenHeader]: token, ...(payload ? { Origin: origin, 'Content-Type': 'application/json' } : {}) },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
      body = await response.json();
    } catch {
      throw new CounterphaseError('The connection to Counterphase was lost.', 'connection_lost');
    }
    if (!response.ok) throw new CounterphaseError(typeof body?.message === 'string' ? body.message : 'Counterphase could not do that.', 'refused');
    return body;
  };
}
