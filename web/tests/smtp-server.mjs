/**
 * A pretend server for outgoing mail. It keeps what it accepted, and hangs up where a test asks for it. Invented mail only.
 *
 * `state.breakAt` is one of STEPS: the connection goes when that step arrives, before the server has done anything. With
 * `accepted` the mail has been taken and only the answer is lost. With `state.isSilent` it takes the text and says nothing.
 */
import net from 'node:net';
import tls from 'node:tls';

import { PASSWORD, USER } from './mail-server.mjs';

export const STEPS = ['connect', 'ehlo', 'starttls', 'ehlo again', 'auth', 'password', 'from', 'to', 'data', 'text', 'end', 'accepted', 'quit'];

/** @param {{ key?: string, cert?: string, isSecure?: boolean, offers?: string[] }} options   With a key it offers STARTTLS, or with `isSecure` speaks only TLS */
export async function startSmtp(t, { key, cert, isSecure = false, offers = ['SIZE 1000000', 'AUTH PLAIN LOGIN'] } = {}) {
  /** @type {any} */
  const state = { accepted: [], commands: [], connections: 0, user: USER, password: PASSWORD, breakAt: null, offline: false, refuse: {}, offers, answer: null, onAccepted: null, isSilent: false };
  const sockets = new Set();
  const serveOne = (socket) => {
    sockets.add(socket);
    serve(socket, state, { key, cert, isSecure });
  };
  const server = isSecure ? tls.createServer({ key, cert }, serveOne) : net.createServer(serveOne);
  server.on('tlsClientError', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const stop = () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  t?.after(stop);
  return Object.assign(state, { port: /** @type {net.AddressInfo} */ (server.address()).port, stop, hangUp: () => sockets.forEach((socket) => socket.destroy()) });
}

function serve(socket, state, { key, cert, isSecure }) {
  state.connections += 1;
  let buffer = '';
  let isEncrypted = isSecure;
  let mail = { from: '', to: [], raw: '' };
  let mode = 'command';
  let user = '';
  const breaks = (step) => {
    if (state.breakAt !== step) return false;
    state.breakAt = null;
    socket.destroy();
    return true;
  };
  const say = (text) => socket.write(`${text}\r\n`);
  const listen = () => {
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      work();
    });
  };
  listen();
  if (state.offline) {
    socket.destroy();
    return;
  }
  if (breaks('connect')) return;
  say('220 mail.example.org ready');

  function work() {
    if (mode === 'text' && buffer && breaks('text')) return;
    for (let at = buffer.indexOf('\r\n'); at !== -1 && !socket.destroyed; at = buffer.indexOf('\r\n')) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 2);
      if (mode === 'text') readText(line);
      else handle(line);
    }
  }

  function readText(line) {
    if (line !== '.') return void (mail.raw += `${line.replace(/^\./, '')}\r\n`);
    mode = 'command';
    if (breaks('end')) return;
    if (state.isSilent) return;
    if (state.refuse.text) return void say(state.refuse.text);
    state.accepted.push(mail);
    state.onAccepted?.(mail);
    mail = { from: '', to: [], raw: '' };
    if (!breaks('accepted')) say('250 taken');
  }

  function signIn(name, password) {
    if (name === state.user && password === state.password) say('235 welcome');
    else say(`535 ${state.password} was expected`);
  }

  function handle(line) {
    state.commands.push(mode === 'command' ? line.replace(/^(AUTH \w+) .*/, '$1') : '(secret)');
    const custom = state.answer?.(line, socket);
    if (custom) return void (custom === true || say(custom));
    if (mode === 'plain') {
      mode = 'command';
      if (breaks('password')) return;
      const [, name, password] = Buffer.from(line, 'base64').toString('utf8').split('\0');
      return signIn(name, password);
    }
    if (mode === 'user') {
      user = Buffer.from(line, 'base64').toString('utf8');
      mode = 'password';
      return void say('334 UGFzc3dvcmQ6');
    }
    if (mode === 'password') {
      mode = 'command';
      return signIn(user, Buffer.from(line, 'base64').toString('utf8'));
    }
    if (/^EHLO /.test(line)) {
      if (breaks(isEncrypted ? 'ehlo again' : 'ehlo')) return;
      const offers = ['mail.example.org', ...state.offers, ...(key && !isEncrypted ? ['STARTTLS'] : [])];
      return void socket.write(offers.map((one, index) => `250${index === offers.length - 1 ? ' ' : '-'}${one}\r\n`).join(''));
    }
    if (line === 'STARTTLS' && key) {
      if (breaks('starttls')) return;
      say('220 go on');
      socket.removeAllListeners('data');
      socket = new tls.TLSSocket(socket, { isServer: true, key, cert });
      isEncrypted = true;
      buffer = '';
      return listen();
    }
    if (line === 'AUTH PLAIN' || line === 'AUTH LOGIN') {
      if (breaks('auth')) return;
      mode = line === 'AUTH PLAIN' ? 'plain' : 'user';
      return void say('334 ');
    }
    if (/^MAIL FROM:/.test(line)) {
      if (breaks('from')) return;
      mail.from = /<([^>]*)>/.exec(line)[1];
      return void say(state.refuse.from || '250 ok');
    }
    if (/^RCPT TO:/.test(line)) {
      if (breaks('to')) return;
      const address = /<([^>]*)>/.exec(line)[1];
      if (state.refuse.to?.[address]) return void say(state.refuse.to[address]);
      mail.to.push(address);
      return void say('250 ok');
    }
    if (line === 'DATA') {
      if (breaks('data')) return;
      if (state.refuse.data) return void say(state.refuse.data);
      mode = 'text';
      return void say('354 go on');
    }
    if (line === 'QUIT') {
      if (breaks('quit')) return;
      return void socket.end('221 bye\r\n');
    }
    say('500 unknown');
  }
}
