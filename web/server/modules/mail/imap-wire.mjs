/** The connection to a mail server: TLS, bytes in, complete IMAP answers out. Every line, literal and wait has a limit. */
import net from 'node:net';
import tls from 'node:tls';

import { AccountError } from '../../account-error.mjs';

const CONNECT_MS = 15_000;
const MAX_LINE = 1024 * 1024;
const MAX_TOTAL = 64 * 1024 * 1024;
const MAX_WAITING = 2 * 1024 * 1024;

/** Whether the last command still counted is not known then. */
/** A server that could not be reached or stopped answering. The app tries again by itself before it says so. */
const unreachable = (message) => Object.assign(new AccountError('temporary', message), { isUnreachable: true });
export const lost = () => Object.assign(unreachable('The connection to the mail server was lost.'), { isLost: true });
export const strange = () => Object.assign(new AccountError('temporary', 'The mail server sent an answer that could not be read.'), { isLost: true });

export async function connect({ host, port }, { signal, ca, plainLoopback }) {
  if (plainLoopback && host !== '127.0.0.1') throw new AccountError('attention', 'An unencrypted connection is refused.');
  if (signal?.aborted) throw new AccountError('stopped', 'Stopped.');
  const socket = plainLoopback
    ? net.connect({ host, port })
    : tls.connect({ host, port, ca, minVersion: 'TLSv1.2', rejectUnauthorized: true, ...(net.isIP(host) ? {} : { servername: host }) });
  return new Promise((resolve, reject) => {
    const finish = (settle, value) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.off('error', onError);
      settle(value);
    };
    const fail = (err) => {
      // Later errors of a closed socket have no meaning, but would end the process without a listener.
      socket.on('error', () => {});
      socket.destroy();
      finish(reject, err);
    };
    const onError = (err) => fail(connectError(err));
    const onAbort = () => fail(new AccountError('stopped', 'Stopped.'));
    const timer = setTimeout(() => fail(unreachable('The mail server did not answer.')), CONNECT_MS);
    signal?.addEventListener('abort', onAbort);
    socket.on('error', onError);
    socket.once(plainLoopback ? 'connect' : 'secureConnect', () => finish(resolve, socket));
  });
}

function connectError(err) {
  const code = String(err?.code || '');
  if (/CERT|ALTNAME|SELF_SIGNED|UNABLE_TO/.test(code)) {
    return new AccountError('attention', 'The mail server has no valid certificate for this name, so nothing was sent to it. Check the server name.');
  }
  if (/SSL|TLS|EPROTO/.test(code)) {
    return new AccountError('attention', 'The mail server has no encrypted connection on this port. Use the port for IMAP with TLS, usually 993.');
  }
  return unreachable(code === 'ENOTFOUND' ? 'The mail server was not found.' : 'The mail server could not be reached.');
}

/** Bytes in, complete IMAP answers out. */
export function createWire(socket, { signal, idleMs, maxLiteral }) {
  let chunks = [];
  let waiting = 0;
  let total = 0;
  let ended = null;
  let wake = null;
  const notify = () => {
    wake?.();
    wake = null;
  };
  const end = (reason) => {
    ended ||= reason;
    socket.destroy();
    notify();
  };
  const onAbort = () => end(new AccountError('stopped', 'Stopped.'));
  signal?.addEventListener('abort', onAbort);
  socket.on('error', () => end(lost()));
  socket.on('close', () => end(lost()));
  socket.on('end', () => end(lost()));
  socket.on('data', (chunk) => {
    chunks.push(chunk);
    waiting += chunk.length;
    total += chunk.length;
    if (total > MAX_TOTAL) end(Object.assign(new AccountError('temporary', 'The mail server sent too much at once.'), { isLost: true }));
    else if (waiting > MAX_WAITING) socket.pause();
    notify();
  });

  async function more(have) {
    while (waiting <= have) {
      if (ended) throw ended;
      socket.resume();
      let timer;
      await new Promise((resolve) => {
        wake = resolve;
        timer = setTimeout(() => end(Object.assign(unreachable('The mail server did not answer.'), { isLost: true })), idleMs);
      });
      clearTimeout(timer);
    }
  }

  function take(length) {
    const taken = [];
    let left = length;
    while (left > 0) {
      const chunk = chunks[0];
      if (chunk.length <= left) {
        taken.push(chunk);
        chunks.shift();
        left -= chunk.length;
      } else {
        taken.push(chunk.subarray(0, left));
        chunks[0] = chunk.subarray(left);
        left = 0;
      }
    }
    waiting -= length;
    return Buffer.concat(taken, length);
  }

  async function readLine() {
    let searched = 0;
    let index = 0;
    for (;;) {
      if (index >= chunks.length) await more(searched);
      const chunk = chunks[index];
      const at = chunk.indexOf(10);
      if (at !== -1) {
        const line = take(searched + at + 1);
        return line.toString('utf8').replace(/\r?\n$/, '');
      }
      searched += chunk.length;
      index += 1;
      if (searched > MAX_LINE) throw strange();
    }
  }

  return {
    write: (text) => {
      if (!ended) socket.write(text);
    },
    /** Text and literals in turn: the first entry is always text. */
    async readResponse() {
      const parts = [];
      for (;;) {
        const line = await readLine();
        const size = /\{(\d{1,10})\}$/.exec(line)?.[1];
        if (size === undefined) return [...parts, line];
        if (Number(size) > maxLiteral || parts.length > 40) throw strange();
        parts.push(line.slice(0, -size.length - 2));
        if (Number(size) > 0) await more(Number(size) - 1);
        parts.push(take(Number(size)));
      }
    },
    close() {
      signal?.removeEventListener('abort', onAbort);
      end(lost());
    },
  };
}
