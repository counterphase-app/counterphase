import { CounterphaseError } from '../errors.mjs';

const MAX_BYTES = 64 * 1024;

/** What an agent sends as data, or nothing in a terminal. */
export async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    total += chunk.length;
    if (total > MAX_BYTES) throw new CounterphaseError('That is too much text at once.', 'invalid_input');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
