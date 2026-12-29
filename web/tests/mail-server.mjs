/**
 * An IMAP server of our own for the tests and for pictures, with folders that really change. Invented mail only.
 * `state.breakAt = { on: /^UID MOVE/, when: 'before' | 'after' }` hangs up once, before or after the work is done.
 */
import net from 'node:net';

export const USER = 'ada@example.org';
export const PASSWORD = 'pa"ss \\wörd-7421';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DEFAULT_AT = '13-Dec-2026 10:00:00 +0100';
/** `13-Dec-2026 10:00:00 +0000` */
export const imapTime = (time) => {
  const iso = new Date(time).toISOString();
  return `${iso.slice(8, 10)}-${MONTHS[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)} ${iso.slice(11, 19)} +0000`;
};
const dayOf = (text) => {
  const [, day, month, year] = /^\s?(\d{1,2})-([A-Z][a-z]{2})-(\d{4})/.exec(text) || [];
  return year ? Date.UTC(Number(year), MONTHS.indexOf(month), Number(day)) : null;
};

/**
 * @typedef {{ uid: number, raw: Buffer, at?: string, size?: number, flags?: string[] }} Message
 * @param {{ messages?: Message[], folders?: Record<string, { mark?: string, messages?: Message[] }>, capabilities?: string, uidValidity?: number, answer?: Function, createServer?: any, port?: number }} options
 *   `messages` are in the inbox. `answer(command, socket, tag)` may return lines to send instead of the normal answer.
 */
export async function startImap(t, { messages = [], folders = {}, capabilities = 'IMAP4rev1 SASL-IR AUTH=PLAIN MOVE UIDPLUS', uidValidity = 77, answer, createServer = net.createServer, port = 0 } = {}) {
  const state = { messages, uidValidity, answer, commands: [], connections: 0, password: PASSWORD, refuse: null, breakAt: null, removed: [] };
  state.folders = { INBOX: { get messages() { return state.messages; }, set messages(list) { state.messages = list; } } };
  for (const [name, { mark = '', messages: list = [] }] of Object.entries(folders)) state.folders[name] = { mark, messages: list };
  /** Where a message is, by its subject. */
  state.where = (subject) => Object.entries(state.folders).filter(([, folder]) => folder.messages.some(({ raw }) => raw.includes(`Subject: ${subject}\r\n`))).map(([name]) => name);
  const server = createServer((socket) => serve(socket, state, capabilities));
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const sockets = new Set();
  server.on('connection', (socket) => sockets.add(socket));
  state.hangUp = () => sockets.forEach((socket) => socket.destroy());
  const stop = () => {
    state.hangUp();
    server.close();
  };
  t?.after(stop);
  return Object.assign(state, { port: server.address().port, stop });
}

const unquote = (text) => (text.startsWith('"') ? text.slice(1, -1).replace(/\\(.)/g, '$1') : text);

function serve(socket, state, capabilities) {
  state.connections += 1;
  let buffer = Buffer.alloc(0);
  let checkedTls = Boolean(socket.encrypted);
  let ignoringTls = false;
  let pendingAuth = null;
  let waiting = null;
  let appending = null;
  let open = null;
  socket.on('error', () => {});
  socket.write(`* OK [CAPABILITY ${capabilities}] ready\r\n`);
  const accepts = (user, password) => user === USER && password === state.password;
  const fromPlain = (text) => {
    const [, user, password] = Buffer.from(text, 'base64').toString('utf8').split('\0');
    return accepts(user, password);
  };
  const signedIn = (tag, ok) => socket.write(ok ? `${tag} OK welcome\r\n` : `${tag} NO [AUTHENTICATIONFAILED] ${state.password} was expected\r\n`);

  socket.on('data', (chunk) => {
    if (ignoringTls) return;
    buffer = Buffer.concat([buffer, chunk]);
    if (!checkedTls) {
      if (buffer.length < 2) return;
      checkedTls = true;
      // A TLS ClientHello on a plain socket is a handshake, not an IMAP command; random bytes in it may contain CRLF.
      if (buffer[0] === 0x16 && buffer[1] === 0x03) {
        ignoringTls = true;
        buffer = Buffer.alloc(0);
        return;
      }
    }
    for (let at = buffer.indexOf('\r\n'); at !== -1 && !socket.destroyed; at = buffer.indexOf('\r\n')) {
      if (appending) {
        if (buffer.length < appending.bytes + 2) return;
        append(appending, buffer.subarray(0, appending.bytes));
        buffer = buffer.subarray(appending.bytes + 2);
        appending = null;
        continue;
      }
      let line = buffer.subarray(0, at).toString('utf8');
      buffer = buffer.subarray(at + 2);
      if (pendingAuth) {
        const tag = pendingAuth;
        pendingAuth = null;
        signedIn(tag, fromPlain(line));
        continue;
      }
      if (waiting) {
        line = `${waiting}${line}`;
        waiting = null;
      }
      const [, tag, folder, bytes] = /^(\S+) APPEND ("[^"]*"|INBOX) .*\{(\d+)\}$/.exec(line) || [];
      if (tag) {
        appending = { tag, folder: unquote(folder), bytes: Number(bytes) };
        state.commands.push(`APPEND ${folder}`);
        if (state.refuse?.test('APPEND')) {
          appending = null;
          socket.write(`${tag} NO not here\r\n`);
        } else socket.write('+ go on\r\n');
        continue;
      }
      if (/\{\d+\}$/.test(line)) {
        waiting = line.replace(/\{\d+\}$/, '');
        socket.write('+ go on\r\n');
        continue;
      }
      const space = line.indexOf(' ');
      handle(line.slice(0, space), line.slice(space + 1));
    }
  });

  function append({ tag, folder }, raw) {
    const breaks = state.breakAt?.on.test('APPEND') ? state.breakAt.when : null;
    if (breaks) state.breakAt = null;
    if (breaks === 'before') return void socket.destroy();
    const { messages: list } = state.folders[folder];
    list.push({ uid: Math.max(100, ...list.map(({ uid }) => uid)) + 1, raw: Buffer.from(raw), flags: ['\\Seen'], at: imapTime(Date.now()) });
    if (breaks === 'after') return void socket.destroy();
    socket.write(`${tag} OK done\r\n`);
  }

  function handle(tag, command) {
    state.commands.push(command.replace(/^(LOGIN|AUTHENTICATE PLAIN).*/, '$1'));
    const custom = state.answer?.(command, socket, tag);
    if (custom === true) return;
    if (custom) {
      for (const part of custom) socket.write(part);
      socket.write(`${tag} OK done\r\n`);
      return;
    }
    const breaks = state.breakAt?.on.test(command) ? state.breakAt.when : null;
    if (breaks) state.breakAt = null;
    if (breaks === 'before') return void socket.destroy();
    if (state.refuse?.test(command)) return void socket.write(`${tag} NO not here\r\n`);
    if (command === 'CAPABILITY') socket.write(`* CAPABILITY ${capabilities}\r\n${tag} OK done\r\n`);
    else if (command === 'AUTHENTICATE PLAIN') {
      pendingAuth = tag;
      socket.write('+ \r\n');
    } else if (command.startsWith('AUTHENTICATE PLAIN ')) signedIn(tag, fromPlain(command.slice(19)));
    else if (command.startsWith('LOGIN ')) {
      const [user, password] = [...command.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1].replace(/\\(.)/g, '$1'));
      signedIn(tag, accepts(user, password));
    } else if (command === 'LOGOUT') socket.end(`* BYE\r\n${tag} OK bye\r\n`);
    else {
      const lines = work(command);
      if (breaks === 'after') return void socket.destroy();
      if (!lines) return void socket.write(`${tag} BAD unknown\r\n`);
      for (const part of lines) socket.write(part);
      socket.write(`${tag} ${lines.ending || 'OK done'}\r\n`);
    }
  }

  const chosen = (set) => {
    const ranges = set.split(',').map((one) => one.split(':').map(Number));
    return open.messages.filter(({ uid }) => ranges.some(([from, to = from]) => uid >= from && uid <= to));
  };
  function copyTo(list, name) {
    const target = state.folders[name];
    for (const message of list) target.messages.push({ ...message, flags: (message.flags || []).filter((flag) => flag !== '\\Deleted'), uid: Math.max(100, ...target.messages.map(({ uid }) => uid)) + 1 });
  }

  function work(command) {
    if (command.startsWith('LIST ')) return Object.entries(state.folders).map(([name, { mark = '' }]) => `* LIST (${mark}) "/" "${name}"\r\n`);
    if (/^(SELECT|EXAMINE) /.test(command)) {
      open = state.folders[unquote(command.slice(command.indexOf(' ') + 1))];
      if (!open) return Object.assign([], { ending: 'NO no such folder' });
      return Object.assign([`* ${open.messages.length} EXISTS\r\n* OK [UIDVALIDITY ${state.uidValidity}] ok\r\n`], { ending: command.startsWith('EXAMINE') ? 'OK [READ-ONLY] opened' : 'OK [READ-WRITE] opened' });
    }
    if (command.startsWith('CREATE ')) {
      state.folders[unquote(command.slice(7))] ??= { mark: command.includes('Sent') ? '\\Sent' : '', messages: [] };
      return [];
    }
    if (!open) return null;
    if (command.startsWith('UID SEARCH')) return [`* SEARCH ${search(command).map(({ uid }) => uid).join(' ')}\r\n`];
    if (command.startsWith('UID FETCH')) return chosen(command.split(' ')[2]).flatMap((message) => fetched(message, open.messages.indexOf(message) + 1, command));
    const [, name, set, rest] = /^UID (STORE|COPY|MOVE|EXPUNGE) (\S+) ?(.*)$/.exec(command) || [];
    if (!name) return null;
    const list = chosen(set);
    if (name === 'STORE') {
      const [, sign, flags] = /^([+-])FLAGS\.SILENT \((.*)\)$/.exec(rest);
      for (const message of list) message.flags = [...(message.flags || []).filter((flag) => flag !== flags), ...(sign === '+' ? [flags] : [])];
      return [];
    }
    const target = unquote(rest);
    if ((name === 'COPY' || name === 'MOVE') && !state.folders[target]) return Object.assign([], { ending: 'NO [TRYCREATE] no such folder' });
    if (name === 'COPY' || name === 'MOVE') copyTo(list, target);
    if (name === 'MOVE') open.messages = open.messages.filter((message) => !list.includes(message));
    if (name === 'EXPUNGE') {
      const gone = list.filter(({ flags = [] }) => flags.includes('\\Deleted'));
      state.removed.push(...gone);
      open.messages = open.messages.filter((message) => !gone.includes(message));
    }
    return [];
  }

  function search(command) {
    const since = dayOf(/SINCE (\S+)/.exec(command)?.[1] || '');
    const before = dayOf(/BEFORE (\S+)/.exec(command)?.[1] || '');
    const headers = [...command.matchAll(/HEADER (MESSAGE-ID|IN-REPLY-TO|REFERENCES) "([^"]*)"/g)];
    const priority = command.includes('OR UNSEEN OR FLAGGED ANSWERED');
    const words = [...command.matchAll(/TEXT (?:"((?:[^"\\]|\\.)*)"|(\S+))/g)].map((match) => (match[1] ?? match[2]).toLowerCase());
    return open.messages.filter(({ at = DEFAULT_AT, raw, flags = [] }) => {
      const text = raw.toString('utf8');
      const day = dayOf(at);
      const matchesHeader = ([, field, value]) => extractHeadersOnly(raw, [field.toLowerCase()]).includes(value);
      return !flags.includes('\\Deleted') && (!since || (day ?? since) >= since) && (!before || (day ?? 0) < before)
        && (!priority || !flags.includes('\\Seen') || flags.includes('\\Flagged') || flags.includes('\\Answered'))
        && (!headers.length || headers.some(matchesHeader)) && words.every((word) => text.toLowerCase().includes(word));
    });
  }
}

function fetched({ uid, raw, size, at = DEFAULT_AT, flags = [] }, number, command) {
  const headerFields = /BODY\.PEEK\[HEADER\.FIELDS \(([^)]+)\)\]/i.exec(command);
  if (headerFields) {
    const names = headerFields[1].trim().split(/\s+/).map((n) => n.toLowerCase());
    const bytes = extractHeadersOnly(raw, names);
    return [`* ${number} FETCH (UID ${uid} INTERNALDATE "${at}" BODY[HEADER.FIELDS (${headerFields[1]})] {${bytes.length}}\r\n`, bytes, ')\r\n'];
  }
  const part = /BODY\.PEEK\[([\d.]*)\](?:<0\.(\d+)>)?/.exec(command);
  if (!part) return [`* ${number} FETCH (UID ${uid} FLAGS (${flags.join(' ')}))\r\n`];
  const bytes = part[1] ? partOf(raw, part[1]) : raw.subarray(0, Number(part[2]));
  if (!bytes) return [`* ${number} FETCH (UID ${uid} BODY[${part[1]}] NIL)\r\n`];
  const structure = command.includes('BODYSTRUCTURE') ? ` BODYSTRUCTURE ${structureOf(raw)}` : '';
  // In two pieces, as on a real network.
  return [`* ${number} FETCH (UID ${uid} FLAGS (${flags.join(' ')}) RFC822.SIZE ${size || raw.length} INTERNALDATE "${at}"${structure} BODY[${part[1]}]${part[2] ? '<0>' : ''} {${bytes.length}}\r\n`, bytes.subarray(0, 7), bytes.subarray(7), ')\r\n'];
}

function extractHeadersOnly(raw, allowedLower) {
  const text = raw.toString('latin1');
  const end = text.indexOf('\r\n\r\n');
  const head = end === -1 ? text : text.slice(0, end);
  const unfolded = head.replace(/\r\n[ \t]/g, ' ');
  const kept = [];
  for (const line of unfolded.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (allowedLower.includes(name)) kept.push(line);
  }
  return Buffer.from(`${kept.join('\r\n')}\r\n\r\n`, 'latin1');
}

// ---- Parts of a message -----------------------------------------------------------------------------

function split(raw) {
  const text = raw.toString('latin1');
  const end = text.indexOf('\r\n\r\n');
  const head = (end === -1 ? text : text.slice(0, end)).replace(/\r\n[ \t]/g, ' ');
  const header = (name) => new RegExp(`(?:^|\r\n)${name}: *([^\r]*)`, 'i').exec(head)?.[1] || '';
  return { header, body: end === -1 ? Buffer.alloc(0) : raw.subarray(end + 4) };
}

function childrenOf(raw) {
  const { header, body } = split(raw);
  const boundary = /boundary="?([^";]+)"?/i.exec(header('Content-Type'))?.[1];
  if (!boundary) return null;
  return body.toString('latin1').split(`--${boundary}`).slice(1, -1).map((part) => Buffer.from(part.replace(/^\r\n/, '').replace(/\r\n$/, ''), 'latin1'));
}

function partOf(raw, path) {
  let at = raw;
  for (const number of path.split('.')) {
    const children = childrenOf(at);
    if (!children) return number === '1' ? split(at).body : null;
    at = children[Number(number) - 1];
    if (!at) return null;
  }
  return split(at).body;
}

function structureOf(raw) {
  const children = childrenOf(raw);
  const { header, body } = split(raw);
  const type = header('Content-Type') || 'text/plain';
  const [, kind, subtype] = /^([\w-]+)\/([\w.+-]+)/.exec(type) || ['', 'text', 'plain'];
  if (children) return `(${children.map(structureOf).join('')} "${subtype}" NIL NIL NIL)`;
  const parameters = (text) => {
    const pairs = [...text.matchAll(/;\s*([\w*-]+)="?([^";]*)"?/g)].map(([, name, value]) => `"${name}" "${value}"`);
    return pairs.length ? `(${pairs.join(' ')})` : 'NIL';
  };
  const disposition = header('Content-Disposition');
  const shown = disposition ? `("${disposition.split(';')[0]}" ${parameters(disposition)})` : 'NIL';
  const id = header('Content-ID');
  return `("${kind}" "${subtype}" ${parameters(type)} ${id ? `"${id}"` : 'NIL'} NIL "${header('Content-Transfer-Encoding') || '7bit'}" ${body.length}${kind.toLowerCase() === 'text' ? ' 1' : ''} NIL ${shown} NIL NIL)`;
}
