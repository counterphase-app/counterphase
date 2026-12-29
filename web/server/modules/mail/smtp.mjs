/**
 * Sends one mail over an encrypted connection (RFC 5321). Port 465 is encrypted from the first byte. On every other port the
 * server has to offer STARTTLS, and without it nothing is said, so nobody in between can take the encryption away.
 *
 * Either every address is accepted and the mail goes to all of them, or nothing goes out. `beforeText` is called just before
 * the first byte of the mail. An error with `isOut` means that nobody knows whether the server took it. Any other error
 * means that it did not.
 */
import net from 'node:net';
import tls from 'node:tls';

import { AccountError } from '../../account-error.mjs';
import { xoauth2 } from './imap.mjs';
import { directionTo } from '../../../src/places/settings/table.js';

const CONNECT_MS = 15_000;
const ANSWER_MS = 30_000;
/**
 * RFC 5321 (4.5.3.2.6) says to wait ten minutes for the answer to the whole mail, because some servers look through it first.
 * Giving up earlier costs the person more than waiting: nobody would know whether it went out, and sending it again could
 * bring it twice. They need not stay for it, and the page says so.
 */
export const ACCEPT_MS = 10 * 60_000;
const MAX_LINE = 4096;
const MAX_LINES = 200;
const NAME = '[127.0.0.1]';

const lost = () => new AccountError('temporary', 'The connection to the mail server was lost.');
const strange = () => new AccountError('temporary', 'The mail server sent an answer that could not be read.');
const NO_PASSWORDS = 'The server for outgoing mail does not accept a password from other programs.';
const NOT_ENCRYPTED = 'This server offers no encrypted way to send mail, so nothing was sent. Check the server for outgoing mail.';

/**
 * @typedef {{ host: string, port: number, user: string, password?: string, accessToken?: string }} Outlet   `accessToken` for an account joined by signing in
 * @param {Outlet} outlet
 * @param {{ from: string, recipients: string[], raw: string }} mail   `raw` has only ASCII, and lines that end in CRLF
 * @param {{ beforeText: () => void, signal?: AbortSignal, ca?: string, plainLoopback?: boolean, answerMs?: number, acceptMs?: number, securePort?: number, goTo?: { host: string, port: number } }} options
 *   All but the first two are for tests. `goTo` is where the connection really goes, while the certificate is still checked for the server's own name. An unencrypted connection is only possible to 127.0.0.1
 */
export async function transmit(outlet, { from, recipients, raw }, { beforeText, signal, ca, plainLoopback = false, answerMs = ANSWER_MS, acceptMs = ACCEPT_MS, securePort = 465, goTo }) {
  let line = await open(outlet, { signal, ca, plainLoopback, answerMs, securePort, goTo });
  let isOut = false;
  try {
    let can = await hello(line);
    if (!line.isEncrypted && !plainLoopback) {
      if (!can.has('STARTTLS')) throw new AccountError('attention', NOT_ENCRYPTED);
      await line.ask('STARTTLS', 2, () => new AccountError('attention', NOT_ENCRYPTED));
      line = await line.encrypt({ host: outlet.host, ca });
      // What was said without encryption no longer counts.
      can = await hello(line);
    }
    await signIn(line, can, outlet);
    const limit = Number(can.get('SIZE')) || Infinity;
    if (raw.length > limit) throw tooLarge();
    await line.ask(`MAIL FROM:<${from}>${can.has('SIZE') ? ` SIZE=${raw.length}` : ''}`, 2, (code, detail) => generally(code, detail) || (code >= 500 ? new AccountError('refused', 'Your mail server does not let you send from this address.') : busy()));
    await askAll(line, recipients);
    await line.ask('DATA', 3, refusedText);
    beforeText();
    isOut = true;
    line.write(`${raw.replace(/^\./gm, '..')}.\r\n`);
    await line.read(2, (code, detail) => {
      isOut = false;
      return refusedText(code, detail);
    }, acceptMs);
    isOut = false;
    line.write('QUIT\r\n');
  } catch (err) {
    throw Object.assign(err, { isOut });
  } finally {
    line.close();
  }
}

/** Every address is asked, so that the person hears of all the wrong ones at once. */
async function askAll(line, recipients) {
  const refused = [];
  let isWrong = false;
  let isForbidden = false;
  for (const address of recipients) {
    await line.ask(`RCPT TO:<${address}>`, 2, (code, detail) => {
      const reason = generally(code, detail);
      if (reason) return reason;
      refused.push(address);
      isWrong ||= code >= 500;
      isForbidden ||= code >= 500 && /^5\.7\./.test(detail);
      return null;
    });
  }
  if (!refused.length) return;
  const names = refused.slice(0, 3).join(', ') + (refused.length > 3 ? ` and ${refused.length - 3} more` : '');
  const rest = recipients.length > refused.length ? ' It was not sent to the others either.' : '';
  if (isForbidden) throw new AccountError('refused', `Your mail server does not let you send to ${names}.${rest}`);
  throw new AccountError('refused', isWrong ? `Your mail server does not accept ${names}. Check the address.${rest}` : `Your mail server cannot send to ${names} right now.${rest}`);
}

/** @returns {Promise<Map<string, string>>}   What the server can do */
async function hello(line) {
  const answer = await line.ask(`EHLO ${NAME}`, 2, () => new AccountError('attention', 'This does not look like a server for outgoing mail. Check its name.'));
  return new Map(answer.slice(1).map((one) => {
    const [name, ...rest] = one.trim().split(/[ =]/);
    return [name.toUpperCase(), rest.join(' ').toUpperCase()];
  }));
}

async function signIn(line, can, { user, password, accessToken }) {
  const ways = new Set((can.get('AUTH') || '').split(' '));
  if (accessToken) {
    if (!ways.has('XOAUTH2')) throw new AccountError('attention', 'The server for outgoing mail does not accept signing in with your account.');
    const refusedToken = (code) => (code >= 500 ? new AccountError('signin', `The server for outgoing mail did not accept the sign-in. Sign in again in ${directionTo('mail.accounts')}.`) : busy());
    // A refusal can come as a 334 challenge first, which is answered with an empty line (RFC 7628).
    let isChallenged = false;
    await line.ask(`AUTH XOAUTH2 ${xoauth2(user, accessToken)}`, 2, (code) => {
      isChallenged = code === 334;
      return isChallenged ? null : refusedToken(code);
    });
    if (isChallenged) {
      line.write('\r\n');
      await line.read(2, refusedToken);
    }
    return;
  }
  const refused = (code, detail) => (detail === '5.7.139' ? new AccountError('attention', NO_PASSWORDS) : code >= 500
    ? new AccountError('signin', `The server for outgoing mail refused your sign-in. Enter the app password again in ${directionTo('mail.accounts')}.`)
    : busy());
  const encode = (text) => Buffer.from(text, 'utf8').toString('base64');
  if (ways.has('PLAIN')) {
    await line.ask('AUTH PLAIN', 3, refused);
    await line.ask(encode(`\0${user}\0${password}`), 2, refused);
  } else if (ways.has('LOGIN')) {
    await line.ask('AUTH LOGIN', 3, refused);
    await line.ask(encode(user), 3, refused);
    await line.ask(encode(password), 2, refused);
  } else throw new AccountError('attention', NO_PASSWORDS);
}

const busy = () => new AccountError('temporary', 'Your mail server is refusing requests for now.');
const tooLarge = () => new AccountError('refused', 'This mail is too large for your mail server.');
/**
 * What the second code says about the whole mail (RFC 3463, and what Google makes of it), also when the first code says something
 * else. A plain 552 without one means that the mail is too large.
 */
function generally(code, detail) {
  if (/^[45]\.4\.5$/.test(detail)) return code >= 500 ? new AccountError('temporary', 'You sent as much mail as your mail server allows in one day. Try again tomorrow.') : busy();
  if (/^[45]\.5\.3$/.test(detail)) return new AccountError('refused', 'Your mail server does not accept this many people in one mail. Send it to fewer people at a time.');
  if (/^[45]\.(3\.4|2\.3)$/.test(detail) || (code === 552 && !detail)) return tooLarge();
  return null;
}
const refusedText = (code, detail) => generally(code, detail) || (code < 500 ? busy()
  : new AccountError('refused', /^5\.7\./.test(detail) ? 'Your mail server refused this mail, because it looks like spam or breaks one of its rules.' : 'Your mail server refused this mail.'));

// ---- The connection -------------------------------------------------------------------------------

async function open({ host, port }, { signal, ca, plainLoopback, answerMs, securePort, goTo }) {
  if (plainLoopback && host !== '127.0.0.1') throw new AccountError('attention', 'An unencrypted connection is refused.');
  const isEncrypted = port === securePort && !plainLoopback;
  const socket = isEncrypted ? secure({ host, port, ca, ...(goTo && { servername: host, ...goTo }) }) : net.connect(goTo || { host, port });
  await ready(socket, isEncrypted ? 'secureConnect' : 'connect', signal);
  const line = createLine(socket, { signal, answerMs, isEncrypted });
  try {
    await line.read(2, busy);
  } catch (err) {
    line.close();
    throw err;
  }
  return line;
}

const secure = ({ host, ...how }) => tls.connect({ host, minVersion: 'TLSv1.2', rejectUnauthorized: true, ...(net.isIP(host) ? {} : { servername: host }), ...how });

function ready(socket, event, signal) {
  return new Promise((resolve, reject) => {
    const finish = (settle, value) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.off('error', onError);
      settle(value);
    };
    const fail = (err) => {
      socket.on('error', () => {});
      socket.destroy();
      finish(reject, err);
    };
    const onError = (err) => fail(connectError(err));
    const onAbort = () => fail(new AccountError('stopped', 'Stopped.'));
    const timer = setTimeout(() => fail(new AccountError('temporary', 'The server for outgoing mail did not answer.')), CONNECT_MS);
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort);
    socket.on('error', onError);
    socket.once(event, () => finish(resolve));
  });
}

function connectError(err) {
  const code = String(err?.code || '');
  if (/CERT|ALTNAME|SELF_SIGNED|UNABLE_TO/.test(code)) return new AccountError('attention', 'The server for outgoing mail has no valid certificate for its name, so nothing was sent to it. Check the server name.');
  if (/SSL|TLS|EPROTO/.test(code)) return new AccountError('attention', NOT_ENCRYPTED);
  return new AccountError('temporary', code === 'ENOTFOUND' ? 'The server for outgoing mail was not found.' : 'Couldn’t connect to the outgoing mail server. Check your connection before trying again.');
}

/** Lines out, whole answers in. Nothing that the server says is ever repeated to anybody. */
function createLine(socket, { signal, answerMs, isEncrypted }) {
  let text = '';
  let ended = null;
  let wake = () => {};
  const end = (reason) => {
    ended ||= reason;
    socket.destroy();
    wake();
  };
  const onAbort = () => end(new AccountError('stopped', 'Stopped.'));
  const onLost = () => end(lost());
  const onData = (chunk) => {
    text += chunk.toString('latin1');
    if (text.length > MAX_LINE * MAX_LINES) end(strange());
    wake();
  };
  const listeners = { error: onLost, close: onLost, end: onLost, data: onData };
  for (const [name, listener] of Object.entries(listeners)) socket.on(name, listener);
  signal?.addEventListener('abort', onAbort);
  const letGo = () => signal?.removeEventListener('abort', onAbort);

  async function nextLine(until) {
    for (;;) {
      const at = text.indexOf('\n');
      if (at > MAX_LINE) throw strange();
      if (at !== -1) {
        const line = text.slice(0, at).replace(/\r$/, '');
        text = text.slice(at + 1);
        return line;
      }
      if (text.length > MAX_LINE) throw strange();
      if (ended) throw ended;
      let timer;
      await new Promise((resolve) => {
        wake = () => resolve(undefined);
        timer = setTimeout(() => end(new AccountError('temporary', 'The server for outgoing mail did not answer.')), Math.max(1, until - performance.now()));
      });
      clearTimeout(timer);
    }
  }

  const line = {
    isEncrypted,
    /** The text of an answer, when it starts with this digit. Otherwise what `refusal` makes of the code, or nothing when that is null. */
    async read(kind, refusal, waitMs = answerMs) {
      const until = performance.now() + waitMs;
      const lines = [];
      for (;;) {
        const [, code, more, rest] = /^([2-5]\d\d)(?:([ -])(.*))?$/.exec(await nextLine(until)) || [];
        if (!code || lines.length >= MAX_LINES) throw strange();
        lines.push(rest || '');
        if (more === '-') continue;
        if (Number(code[0]) === kind) return lines;
        // The server is about to hang up, whatever was asked.
        const reason = code === '421' ? busy() : refusal(Number(code), /^[245]\.\d{1,3}\.\d{1,3}(?= |$)/.exec(lines[0])?.[0] || '');
        if (reason) throw reason;
        return lines;
      }
    },
    write(command) {
      if (!ended) socket.write(command);
    },
    ask(command, kind, refusal) {
      if (/[\r\n]/.test(command)) throw new AccountError('attention', 'This address has characters that cannot be used.');
      line.write(`${command}\r\n`);
      return line.read(kind, refusal);
    },
    /** The same connection, encrypted from here. What came before that in the same breath was not from the server. */
    async encrypt({ host, ca }) {
      if (text) throw strange();
      for (const [name, listener] of Object.entries(listeners)) socket.off(name, listener);
      letGo();
      const inner = secure({ host, ca, socket });
      await ready(inner, 'secureConnect', signal);
      return createLine(inner, { signal, answerMs, isEncrypted: true });
    },
    close() {
      letGo();
      // What was written last still goes out.
      if (!ended) socket.end();
      ended ||= lost();
      setTimeout(() => socket.destroy(), 1000).unref();
    },
  };
  return line;
}
