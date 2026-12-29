/** Questions in a terminal, with a prompt that does not show what is typed. */
import readline from 'node:readline/promises';

import { PROVIDERS } from './credentials.mjs';
import { CounterphaseError } from './errors.mjs';

/** Thrown when the person presses Ctrl+C or closes the input. */
export class SetupInterrupted extends Error {
  name = 'SetupInterrupted';
}

/**
 * @param {{ input?: NodeJS.ReadStream, output?: NodeJS.WriteStream }} [streams]
 */
export function createTerminal({ input = process.stdin, output = process.stdout } = {}) {
  return {
    isWindow: Boolean(input.isTTY && output.isTTY),
    print: (line = '') => output.write(`${line}\n`),
    async ask(prompt) {
      const rl = readline.createInterface({ input, output, terminal: Boolean(input.isTTY) });
      try {
        return (await new Promise((resolve, reject) => {
          rl.once('close', () => reject(new SetupInterrupted()));
          rl.once('SIGINT', () => reject(new SetupInterrupted()));
          rl.question(prompt).then(resolve, reject);
        })).trim();
      } finally {
        rl.close();
      }
    },
    askHidden: (prompt) => askHidden(prompt, { input, output }),
  };
}

/** Read one line without echoing it. Needs a real terminal. */
export function askHidden(prompt, { input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    return Promise.reject(
      new CounterphaseError('Keys can only be typed into a real terminal window. Nothing was read.', 'needs_terminal'),
    );
  }
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (settle, result) => {
      input.off('data', onData);
      input.setRawMode(false);
      input.pause();
      output.write('\n');
      settle(result);
    };
    const onData = (chunk) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return finish(resolve, value);
        if (ch === '\u0003' || ch === '\u0004') return finish(reject, new SetupInterrupted());
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        // Terminals can wrap pasted text in escape sequences, which fail the key check later.
        else if (value.length < 1000) value += ch;
      }
    };
    output.write(prompt);
    input.setRawMode(true);
    input.on('data', onData);
    input.resume();
  });
}

/** Save a provider key. Returns false when the person leaves it empty. */
export async function enterKey(terminal, credentials, provider) {
  const { available, where, reason } = await credentials.availability();
  if (!available) throw new CounterphaseError(reason, 'keys_unavailable');
  const secret = await terminal.askHidden(`${PROVIDERS[provider].label} API key (hidden, Enter to skip): `);
  if (!secret) return false;
  await credentials.set(provider, secret.replace(/^\u001b\[200~|\u001b\[201~$/g, '').trim());
  terminal.print(`API key saved in ${where}.`);
  return true;
}
