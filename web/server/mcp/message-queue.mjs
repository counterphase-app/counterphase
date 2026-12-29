/**
 * Local queue for agent messages when the Counterphase server is off.
 * Written only by the plugin's own program (never directly by the agent), inside the data folder,
 * readable only by the person (0600), at most 100 messages. Expired messages are dropped.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { CounterphaseError } from '../errors.mjs';
import { DEFAULT_EXPIRY_MS, readSendBody } from '../modules/messages/read.mjs';

export const MAX_QUEUED = 100;
const MAX_QUEUE_BYTES = 2 * 1024 * 1024;
const MAX_NOTICES = 50;
const LOCK_WAIT_MS = 10_000;
const SQLITE_BUSY = 5;
const FORMAT = 'counterphase-message-queue-1';
const TRANSIENT_CODES = new Set(['not_running', 'starting', 'connection_lost', 'timeout']);
const PERMANENT_ERROR_CODES = new Set(['invalid_request', 'expired', 'not_found']);

/** Per-installation queue file path inside `dataDir/modules/`. */
export function queueFileOf(dataDir, who) {
  const tag = crypto.createHash('sha256').update(`${who?.program || 'unknown'}\0${who?.place || ''}`).digest('hex').slice(0, 12);
  return path.join(dataDir, 'modules', `message-queue-${tag}.queue`);
}

export const isTransientError = (err) => Boolean(err instanceof CounterphaseError && TRANSIENT_CODES.has(err.code));

/** Within this program the next one waits for the one before it. @type {Map<string, Promise<any>>} */
const turns = new Map();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {{ dataDir: string, who: { program: string, place: string } | null, now?: () => number }} options */
export function openMessageQueue({ dataDir, who, now = Date.now }) {
  const file = queueFileOf(dataDir, who);
  const lockFile = `${file}.lock`;

  /** One at a time, also between programs. SQLite holds the lock, so the system lets go of it when its program dies. */
  function withLock(fn) {
    const turn = (turns.get(file) || Promise.resolve()).catch(() => {}).then(async () => {
      const release = await takeLock();
      try {
        return await fn();
      } finally {
        release();
      }
    });
    turns.set(file, turn);
    return turn.finally(() => turns.get(file) === turn && turns.delete(file));
  }

  async function takeLock() {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fs.writeFile(lockFile, '', { flag: 'a', mode: 0o600 });
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    for (const end = performance.now() + LOCK_WAIT_MS; performance.now() < end; await wait(10 + Math.random() * 20)) {
      const lock = new DatabaseSync(lockFile, { timeout: 0 });
      try {
        lock.exec('BEGIN EXCLUSIVE');
        return () => lock.close();
      } catch (err) {
        lock.close();
        if (err.errcode !== SQLITE_BUSY) throw err;
      }
    }
    throw new CounterphaseError('The local message queue is busy. Try again in a moment.', 'busy');
  }

  async function quarantine(at) {
    const backup = `${file}.damaged-${at}-${crypto.randomBytes(3).toString('hex')}`;
    await fs.rename(file, backup).then(() => fs.chmod(backup, 0o600)).catch(() => fs.rm(file, { force: true }).catch(() => {}));
  }

  async function readState() {
    let stat;
    try {
      stat = await fs.lstat(file);
    } catch (err) {
      if (err.code === 'ENOENT') return { items: [], notices: [], damaged: false };
      throw err;
    }
    const wrongOwner = process.platform !== 'win32' && typeof process.getuid === 'function' && stat.uid !== process.getuid();
    const wrongMode = process.platform !== 'win32' && (stat.mode & 0o077) !== 0;
    if (!stat.isFile() || stat.size > MAX_QUEUE_BYTES || wrongOwner || wrongMode) {
      const at = now();
      await quarantine(at);
      return {
        items: [],
        notices: ['The local message queue file was damaged or had unsafe permissions and has been set aside. Any unsent messages in it could not be delivered.'],
        damaged: true,
      };
    }
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8'));
      if (raw?.format !== FORMAT || !Array.isArray(raw.items)) throw new SyntaxError('Invalid queue format');
      const items = raw.items.filter((one) => one && typeof one.id === 'string' && one.payload && Number.isFinite(one.expiresAt));
      const notices = Array.isArray(raw.notices) ? raw.notices.filter((n) => typeof n === 'string' && n) : [];
      return { items, notices, damaged: false };
    } catch {
      const at = now();
      await quarantine(at);
      return {
        items: [],
        notices: ['The local message queue file was damaged and has been set aside. Any unsent messages in it could not be delivered.'],
        damaged: true,
      };
    }
  }

  async function writeState({ items, notices }) {
    const keptNotices = notices.slice(-MAX_NOTICES);
    if (!items.length && !keptNotices.length) {
      await fs.rm(file, { force: true }).catch(() => {});
      return;
    }
    const dir = path.dirname(file);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify({ format: FORMAT, items, ...(keptNotices.length ? { notices: keptNotices } : {}) }, null, 2)}\n`, { mode: 0o600 });
    await fs.chmod(tmp, 0o600).catch(() => {});
    await fs.rename(tmp, file);
    await fs.chmod(file, 0o600).catch(() => {});
  }

  return {
    file,

    /** Validate and enqueue a message when the server is off. Same id merges fields in place. */
    async enqueue(body, keyHash) {
      const at = now();
      const { message } = readSendBody(body, { now: at });
      if (!message) {
        throw new CounterphaseError('Counterphase is not running, so reply confirmations cannot be sent right now.', 'not_running');
      }
      return withLock(async () => {
        const state = await readState();
        const existing = state.items.filter((one) => one.expiresAt > at);
        const idx = existing.findIndex((one) => one.id === message.ref);
        const prior = idx >= 0 ? existing[idx] : null;
        // A reused message ID under a different key starts a fresh message.
        const prev = prior?.keyHash === keyHash ? prior : null;
        const kind = message.fields.kind || prev?.kind || 'alert';
        const expiresAt = message.fields.expiresAt ?? prev?.expiresAt ?? (at + (DEFAULT_EXPIRY_MS[kind] || DEFAULT_EXPIRY_MS.alert));
        const mergedPayload = {
          ...(prev?.payload || {}),
          ...body,
          expiresAt: new Date(expiresAt).toISOString(),
        };
        const entry = {
          id: message.ref,
          kind,
          payload: mergedPayload,
          ...(keyHash === undefined ? {} : { keyHash }),
          queuedAt: at,
          seq: crypto.randomBytes(6).toString('hex'),
          expiresAt,
        };
        if (idx >= 0) {
          existing[idx] = entry;
        } else {
          if (existing.length >= MAX_QUEUED) {
            throw new CounterphaseError(`The local message queue is full (${MAX_QUEUED} messages). Start Counterphase to deliver them first.`, 'queue_full');
          }
          existing.push(entry);
        }
        await writeState({ items: existing, notices: state.notices });
        return { queued: existing.length, id: message.ref };
      });
    },

    /** List non-expired queued messages. */
    async list() {
      const at = now();
      return withLock(async () => {
        const state = await readState();
        if (state.damaged) await writeState(state);
        return state.items.filter((one) => one.expiresAt > at);
      });
    },

    /** Return and clear any one-time queue notices (refusals or damaged file). */
    async takeNotices() {
      return withLock(async () => {
        const state = await readState();
        const notices = state.notices;
        if (notices.length || state.damaged) {
          await writeState({ items: state.items, notices: [] });
        }
        return notices;
      });
    },

    /**
     * Send queued messages to the server with the same `id` until confirmed.
     * Expired entries are thrown away. Stops on transient offline errors.
     * @param {(payload: any, keyHash?: string) => Promise<any>} sendFn
     */
    async flush(sendFn) {
      const at = now();
      const snapshot = await withLock(async () => {
        const state = await readState();
        const valid = state.items.filter((one) => one.expiresAt > at);
        const dropped = state.items.length - valid.length;
        if (dropped || state.damaged) {
          await writeState({ items: valid, notices: state.notices });
        }
        return { valid, dropped };
      });

      if (!snapshot.valid.length) {
        return { delivered: 0, dropped: snapshot.dropped, remaining: 0, refused: [] };
      }

      let delivered = 0;
      /** @type {Map<string, string | undefined>} */
      const handled = new Map();
      const refusedNotices = [];

      for (const entry of snapshot.valid) {
        // Validate persisted entries again before sending anything to the server.
        let message;
        try {
          ({ message } = readSendBody(entry.payload, { now: now() }));
        } catch (err) {
          if (!(err instanceof CounterphaseError) || err.code !== 'invalid_request') throw err;
        }
        if (!message || message.ref !== entry.id) {
          handled.set(entry.id, entry.seq);
          refusedNotices.push('A queued message could not be sent because its saved details were invalid.');
          continue;
        }
        try {
          const res = await sendFn(entry.payload, entry.keyHash);
          if (res?.refused) {
            handled.set(entry.id, entry.seq);
            refusedNotices.push(`Queued message "${entry.id}" was not stored: ${res.refused.why}`);
          } else {
            handled.set(entry.id, entry.seq);
            delivered += 1;
          }
        } catch (err) {
          if (isTransientError(err)) break;
          if (err instanceof CounterphaseError && err.code === 'queue_identity_changed') {
            handled.set(entry.id, entry.seq);
            refusedNotices.push('A queued message could not be sent because the agent key changed.');
          } else if (err instanceof CounterphaseError && PERMANENT_ERROR_CODES.has(err.code)) {
            handled.set(entry.id, entry.seq);
            refusedNotices.push(`Queued message "${entry.id}" was not stored: ${err.message}`);
          } else {
            break;
          }
        }
      }

      const remaining = await withLock(async () => {
        const nowAt = now();
        const state = await readState();
        const kept = state.items.filter((one) => {
          if (one.expiresAt <= nowAt) return false;
          if (handled.has(one.id) && handled.get(one.id) === one.seq) return false;
          return true;
        });
        await writeState({ items: kept, notices: [...state.notices, ...refusedNotices] });
        return kept.length;
      });

      return { delivered, dropped: snapshot.dropped, remaining, refused: refusedNotices };
    },
  };
}
