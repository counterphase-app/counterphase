/**
 * A small IMAP client over TLS.
 *
 * It reads with BODY.PEEK, so that reading marks nothing. The only changes it knows are: a mark on or off, moving a message
 * to another folder, and the copy of a sent mail. It has no way to send, and none to delete a message for good: where a server cannot move,
 * the message is copied first and only that one is taken out of the old folder.
 *
 * The server's answers are untrusted, so every line, literal, list and wait has a limit.
 */
import { AccountError } from '../../account-error.mjs';
import { fetchFields, imapDate, imapStamp, imapTime, listParts, readFolders } from './imap-parse.mjs';
import { connect, createWire, lost, strange } from './imap-wire.mjs';

const IDLE_MS = 30_000;
const MAX_RESPONSES = 20_000;
const FETCH_BATCH = 10;
const MOVE_BATCH = 200;
/** The text comes first in nearly every message. Files are fetched on their own, when the person asks. */
export const MAX_MESSAGE_BYTES = 256 * 1024;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** As sent, a file is a third larger. */
const MAX_LITERAL = Math.ceil(MAX_FILE_BYTES * 1.4);

/** Headers only for Sent-header evidence: recipients, IDs, dates and bulk/automation markers, never bodies or subjects. */
const INTAKE_HEADER_FIELDS = 'MESSAGE-ID IN-REPLY-TO REFERENCES';
const CONVERSATION_SEARCH_BATCH = 6;
export const SENT_HEADER_FIELDS = 'FROM TO CC MESSAGE-ID IN-REPLY-TO REFERENCES DATE AUTO-SUBMITTED PRECEDENCE LIST-ID LIST-UNSUBSCRIBE';

/**
 * @typedef {{ host: string, port: number, user: string, password?: string, accessToken?: string, address?: string, smtp?: { host: string, port: number },
 *   oauth?: import('../../sign-in/keeper.mjs').Grant }} SignIn   `address` and `smtp` are for sending. An account joined by signing in with Google or
 *   Microsoft has `oauth` and, while in use, an `accessToken` in place of a password
 * @typedef {{ uid: number, receivedAt: number | null, totalBytes: number, raw: Buffer, isSeen: boolean, isAnswered: boolean,
 *   parts: import('./imap-parse.mjs').Part[] }} Fetched
 * @typedef {{ uid: number, receivedAt: number | null, rawHeaders: Buffer }} FetchedHeaders
 * @typedef {Awaited<ReturnType<typeof openMailbox>>} Mailbox
 *
 * @param {SignIn} signIn
 * @param {{ signal?: AbortSignal, ca?: string, plainLoopback?: boolean, idleMs?: number, maxMessageBytes?: number }} [options]
 *   `ca` and `plainLoopback` are for tests. An unencrypted connection is only possible to 127.0.0.1.
 */
export async function openMailbox(signIn, { signal, ca, plainLoopback = false, idleMs = IDLE_MS, maxMessageBytes = MAX_MESSAGE_BYTES } = {}) {
  const socket = await connect(signIn, { signal, ca, plainLoopback });
  const wire = createWire(socket, { signal, idleMs, maxLiteral: MAX_LITERAL });
  let sequence = 0;

  /**
   * Send one command and collect its untagged answers. `onContinue` supplies the lines the server asks for.
   * @param {string} text
   * @param {{ onContinue?: string[], refusal?: () => Error | ((code: string) => Error) }} [options]
   */
  async function command(text, { onContinue = [], refusal = refused } = {}) {
    const tag = `c${(sequence += 1)}`;
    const answers = [];
    const replies = [...onContinue];
    wire.write(`${tag} ${text}\r\n`);
    for (;;) {
      const parts = await wire.readResponse();
      const line = parts[0];
      if (line.startsWith('+')) {
        // An empty reply ends an exchange that was not expected.
        wire.write(`${replies.length ? replies.shift() : ''}\r\n`);
      } else if (line.startsWith('* ')) {
        if (/^\* BYE\b/i.test(line) && text !== 'LOGOUT') throw lost();
        if (answers.push(parts) > MAX_RESPONSES) throw strange();
      } else if (line.startsWith(`${tag} `)) {
        const [, status, code = ''] = /^\S+ (\w+)(?: \[([\w-]+))?/.exec(line) || [];
        if (status?.toUpperCase() === 'OK') return { answers, line };
        throw refusal(code.toUpperCase());
      } else throw strange();
    }
  }

  let can = new Set();
  async function readCapabilities() {
    const { answers } = await command('CAPABILITY');
    can = new Set((answers.map(([line]) => /^\* CAPABILITY (.*)$/i.exec(line)?.[1]).find(Boolean) || '').toUpperCase().split(' '));
  }
  const write = (text) => command(text, { refusal: notAllowed });

  /** @param {string} criteria @param {string[]} [onContinue] */
  async function search(criteria, onContinue) {
    const { answers } = await command(`UID SEARCH ${criteria}`, { onContinue });
    const uids = new Set();
    for (const [line] of answers) {
      if (!/^\* SEARCH\b/i.test(line)) continue;
      for (const word of line.slice(8).split(' ')) if (/^[1-9]\d{0,9}$/.test(word)) uids.add(Number(word));
    }
    return [...uids].sort((a, b) => b - a);
  }

  try {
    const greeting = (await wire.readResponse())[0];
    if (!/^\* (OK|PREAUTH)\b/i.test(greeting)) throw lost();
    if (/^\* OK\b/i.test(greeting)) await authenticate(command, signIn, greeting);
    await readCapabilities();

    return {
      async folders() {
        const folders = readFolders((await command('LIST "" "*"')).answers);
        if (!folders.some(({ role }) => role === 'inbox')) folders.unshift({ path: 'INBOX', name: 'Inbox', role: 'inbox' });
        return folders;
      },

      /**
       * The other commands are about the folder that is open.
       * @param {string} path @param {{ toChange?: boolean }} [options]   Without `toChange` the server itself refuses changes
       */
      async open(path, { toChange = false } = {}) {
        const { answers, line } = await command(`${toChange ? 'SELECT' : 'EXAMINE'} ${nameOf(path)}`);
        const uidValidity = answers.map(([one]) => /\[UIDVALIDITY (\d{1,10})\]/i.exec(one)?.[1]).find(Boolean);
        if (!uidValidity) throw new AccountError('attention', 'This mail server does not number its messages, so Counterphase cannot read it.');
        if (toChange && /\[READ-ONLY\]/i.test(line)) throw notAllowed();
        return { uidValidity };
      },

      /** Numbers of the messages that arrived on or after a day, newest first. */
      listInbox: () => search('UNDELETED'),
      listSince: (time) => search(`SINCE ${imapDate(time)} UNDELETED`),
      listBefore: (time) => search(`BEFORE ${imapDate(time)} UNDELETED`),
      listBetween: (since, before) => search(`SINCE ${imapDate(since)} BEFORE ${imapDate(before)} UNDELETED`),

      /** Older mail that needs attention, including messages in conversations the person answered. */
      async listPriorityBefore(before, conversationIds) {
        const range = `BEFORE ${imapDate(before)} UNDELETED`;
        const uids = new Set(await search(`${range} OR UNSEEN OR FLAGGED ANSWERED`));
        const ids = conversationIds.filter((id) => /^<[!-~]{1,250}>$/.test(id));
        for (let i = 0; i < ids.length; i += CONVERSATION_SEARCH_BATCH) {
          const keys = ids.slice(i, i + CONVERSATION_SEARCH_BATCH).flatMap((id) => INTAKE_HEADER_FIELDS.split(' ').map((field) => `HEADER ${field} ${quote(id)}`));
          try {
            for (const uid of await search(`${range} ${'OR '.repeat(keys.length - 1)}${keys.join(' ')}`)) uids.add(uid);
          } catch (err) {
            if (err.kind !== 'temporary' || err.isLost) throw err;
            break;
          }
        }
        return [...uids].sort((a, b) => b - a);
      },

      /** Numbers of the messages with all of these words, newest first. @param {string[]} words */
      async findText(words) {
        if (words.every((word) => /^[\x20-\x7e]+$/.test(word))) return search(`UNDELETED ${words.map((word) => `TEXT ${quote(word)}`).join(' ')}`);
        const sizes = words.map((word) => `TEXT {${Buffer.byteLength(word)}}`);
        return search(`CHARSET UTF-8 UNDELETED ${sizes[0]}`, words.map((word, index) => (index + 1 < words.length ? `${word} ${sizes[index + 1]}` : word)));
      },

      /** Numbers of the messages with this Message-ID. @param {string} messageId */
      findId: (messageId) => search(`UNDELETED HEADER MESSAGE-ID ${quote(messageId)}`),

      /** What is marked as read and as answered. A number that is gone is missing. @param {number[]} uids */
      async flags(uids) {
        const found = new Map();
        for (let i = 0; i < uids.length; i += MAX_RESPONSES / 10) {
          const { answers } = await command(`UID FETCH ${asSet(uids.slice(i, i + MAX_RESPONSES / 10))} (UID FLAGS)`);
          for (const parts of answers) {
            const fields = /^\* \d+ FETCH /i.test(parts[0]) ? fetchFields(parts) : {};
            if (fields.UID && fields.FLAGS && !fields.FLAGS.some((flag) => String(flag.text).toLowerCase() === '\\deleted')) {
              found.set(Number(fields.UID), marks(fields.FLAGS));
            }
          }
        }
        return found;
      },

      /**
       * Read messages without marking them as read. Calls `onMessage` for each one, and `onBatch` after every few.
       * @param {number[]} uids
       * @param {(message: Fetched) => void} onMessage
       * @param {{ bytes?: number, onBatch?: () => void }} [options]
       */
      async fetch(uids, onMessage, { bytes = maxMessageBytes, onBatch = () => {} } = {}) {
        for (let i = 0; i < uids.length; i += FETCH_BATCH) {
          const wanted = new Set(uids.slice(i, i + FETCH_BATCH));
          const { answers } = await command(`UID FETCH ${[...wanted].join(',')} (UID FLAGS INTERNALDATE RFC822.SIZE BODYSTRUCTURE BODY.PEEK[]<0.${bytes}>)`);
          for (const parts of answers) {
            if (!/^\* \d+ FETCH /i.test(parts[0])) continue;
            const fields = fetchFields(parts);
            const uid = Number(fields.UID);
            if (!wanted.delete(uid) || !fields.body) continue;
            const totalBytes = Math.max(fields.body.length, Number(fields['RFC822.SIZE']) || 0);
            onMessage({ uid, receivedAt: imapTime(fields.INTERNALDATE), totalBytes, raw: fields.body, parts: listParts(fields.BODYSTRUCTURE), ...marks(fields.FLAGS) });
          }
          onBatch();
        }
      },

      /**
       * Read only the allowed Sent header fields (never bodies, never subjects) without marking messages as read.
       * @param {number[]} uids
       * @param {(headers: FetchedHeaders) => void} onHeaders
       * @param {{ onBatch?: () => void, idsOnly?: boolean }} [options]
       */
      async fetchHeaders(uids, onHeaders, { onBatch = () => {}, idsOnly = false } = {}) {
        for (let i = 0; i < uids.length; i += FETCH_BATCH) {
          const wanted = new Set(uids.slice(i, i + FETCH_BATCH));
          const { answers } = await command(`UID FETCH ${[...wanted].join(',')} (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (${idsOnly ? INTAKE_HEADER_FIELDS : SENT_HEADER_FIELDS})])`);
          for (const parts of answers) {
            if (!/^\* \d+ FETCH /i.test(parts[0])) continue;
            const fields = fetchFields(parts);
            const uid = Number(fields.UID);
            if (!wanted.delete(uid) || !fields.body) continue;
            onHeaders({ uid, receivedAt: imapTime(fields.INTERNALDATE), rawHeaders: fields.body });
          }
          onBatch();
        }
      },

      /** One part of a message as it was sent, still encoded. @param {number} uid @param {string} path */
      async part(uid, path) {
        if (!/^\d{1,3}(\.\d{1,3}){0,20}$/.test(path)) throw strange();
        const { answers } = await command(`UID FETCH ${uid} (UID BODY.PEEK[${path}])`);
        for (const parts of answers) {
          if (!/^\* \d+ FETCH /i.test(parts[0])) continue;
          const fields = fetchFields(parts);
          if (Number(fields.UID) === uid && fields.body) return fields.body;
        }
        throw gone();
      },

      /** @param {number[]} uids @param {boolean} isSeen */
      async markSeen(uids, isSeen) {
        for (const some of batches(uids)) await write(`UID STORE ${asSet(some)} ${isSeen ? '+' : '-'}FLAGS.SILENT (\\Seen)`);
      },

      /**
       * To another folder of the same account. A number of a message that is gone does nothing.
       * @param {number[]} uids @param {string} path
       */
      async move(uids, path) {
        for (const some of batches(uids)) {
          if (can.has('MOVE')) {
            await write(`UID MOVE ${asSet(some)} ${nameOf(path)}`);
            continue;
          }
          await this.copy(some, path);
          await this.takeOut(some);
        }
      },

      /** @param {number[]} uids @param {string} path */
      async copy(uids, path) {
        for (const some of batches(uids)) await write(`UID COPY ${asSet(some)} ${nameOf(path)}`);
      },

      /** Only for messages that are already in another folder. Without UIDPLUS they keep the mark, which every mail program hides. */
      async takeOut(uids) {
        await write(`UID STORE ${asSet(uids)} +FLAGS.SILENT (\\Deleted)`);
        if (can.has('UIDPLUS')) await write(`UID EXPUNGE ${asSet(uids)}`);
      },

      canMove: () => can.has('MOVE'),

      /** A mail of our own, marked as read. @param {string} path @param {string} raw   Only ASCII @param {{ at: number }} about */
      async append(path, raw, { at }) {
        await command(`APPEND ${nameOf(path)} (\\Seen) "${imapStamp(at)}" {${raw.length}}`, { onContinue: [raw], refusal: notAllowed });
      },

      /** @param {string} path */
      async makeFolder(path) {
        await write(`CREATE ${nameOf(path)}`);
      },

      async close() {
        try {
          await command('LOGOUT');
        } catch {
          // The server may simply hang up.
        }
        wire.close();
      },
    };
  } catch (err) {
    wire.close();
    throw err;
  }
}

const marks = (flags) => {
  const names = (Array.isArray(flags) ? flags : []).map((flag) => String(flag.text).toLowerCase());
  return { isSeen: names.includes('\\seen'), isAnswered: names.includes('\\answered') };
};

const quote = (text) => `"${text.replace(/["\\]/g, '\\$&')}"`;

/** A name that could end the line would be a command of its own. Servers send other letters as ASCII. */
function nameOf(path) {
  if (!/^[\x20-\x7e]{1,500}$/.test(path)) throw new AccountError('attention', 'This folder has a name that Counterphase cannot use.');
  return path === 'INBOX' ? path : quote(path);
}

/** `1,2,3` as `1:3`, because a line has a limit. @param {number[]} uids */
function asSet(uids) {
  const sorted = [...uids].sort((a, b) => a - b);
  const ranges = [];
  for (const uid of sorted) {
    const last = ranges.at(-1);
    if (last && uid <= last[1] + 1) last[1] = uid;
    else ranges.push([uid, uid]);
  }
  return ranges.map(([from, to]) => (from === to ? from : `${from}:${to}`)).join(',');
}

const batches = (uids) => Array.from({ length: Math.ceil(uids.length / MOVE_BATCH) }, (_, index) => uids.slice(index * MOVE_BATCH, (index + 1) * MOVE_BATCH));

async function authenticate(command, { user, password, accessToken }, greeting) {
  let capabilities = /\[CAPABILITY ([^\]]*)\]/i.exec(greeting)?.[1];
  if (!capabilities) {
    const { answers } = await command('CAPABILITY');
    capabilities = answers.map(([line]) => /^\* CAPABILITY (.*)$/i.exec(line)?.[1]).find(Boolean) || '';
  }
  const offered = new Set(capabilities.toUpperCase().split(' '));
  if (accessToken) {
    // SASL XOAUTH2, as Google and Microsoft describe it. A refusal comes as a challenge, which `command` answers with an empty line.
    if (/[\u0000-\u001f\u007f]/.test(user + accessToken)) throw new AccountError('attention', 'This account’s sign-in cannot be used. Sign in again.');
    const reply = xoauth2(user, accessToken);
    const refusal = (code) => (['UNAVAILABLE', 'INUSE', 'LIMIT', 'SERVERBUG'].includes(code) ? refused() : new AccountError('signin', 'The mail server did not accept the sign-in. Sign in again.'));
    if (offered.has('SASL-IR')) await command(`AUTHENTICATE XOAUTH2 ${reply}`, { refusal });
    else await command('AUTHENTICATE XOAUTH2', { onContinue: [reply], refusal });
    return;
  }
  if (offered.has('AUTH=PLAIN')) {
    const reply = Buffer.from(`\0${user}\0${password}`, 'utf8').toString('base64');
    if (offered.has('SASL-IR')) await command(`AUTHENTICATE PLAIN ${reply}`, { refusal: signInError });
    else await command('AUTHENTICATE PLAIN', { onContinue: [reply], refusal: signInError });
    return;
  }
  if (offered.has('LOGINDISABLED')) {
    throw new AccountError('attention', 'This mail server does not accept a password from other programs.');
  }
  if (!/^[\x20-\x7e]*$/.test(user + password)) {
    throw new AccountError('attention', 'This mail server only accepts passwords with plain letters, digits and signs.');
  }
  await command(`LOGIN ${quote(user)} ${quote(password)}`, { refusal: signInError });
}

/** `user=…^Aauth=Bearer …^A^A`, in base64. @param {string} user @param {string} token */
export const xoauth2 = (user, token) => Buffer.from(`user=${user}\x01auth=Bearer ${token}\x01\x01`, 'utf8').toString('base64');

function signInError(code) {
  if (['UNAVAILABLE', 'INUSE', 'LIMIT', 'SERVERBUG'].includes(code)) return refused();
  return new AccountError('signin', 'The mail server refused the sign-in. Check the user name and use an app password, not your normal password.');
}
const refused = () => new AccountError('temporary', 'The mail server is refusing requests for now.');
const gone = () => new AccountError('gone', 'This message is no longer in your mailbox.');
/** The server answered, and nothing changed. Other failures of a change leave that open. */
const notAllowed = (code = '') => (['UNAVAILABLE', 'INUSE', 'LIMIT', 'SERVERBUG'].includes(code) ? refused() : new AccountError('refused', 'Your mailbox refused this.'));
