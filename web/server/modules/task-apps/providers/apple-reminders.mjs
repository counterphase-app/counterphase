/**
 * Apple Reminders provider (macOS only) speaking to the local `CounterphaseReminders.app` helper
 * over a 0600 Unix domain socket inside a 0700 folder in Counterphase's data directory.
 *
 * Security & privacy rules:
 * - Zero network calls; helper has Foundation + EventKit only and verifies peer UID (`getpeereid`).
 * - Helper is launched via LaunchServices (`/usr/bin/open -g -j -a <bundle>`) ONLY after the person
 *   explicitly clicks Connect in Settings or Setup — never at install or server start.
 * - Accepts only `status`, `list`, `complete`, `uncomplete`, `create`, `update`, `delete` and exits after 60 s idle.
 * - Every change is sent once and NEVER retried automatically.
 * - A helper built before `uncomplete`, `update`, `delete` and times answers `unsupported_command`, which is said plainly.
 */
import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { cleanTaskNote, cleanTaskTitle, enrichTask, sortTasks, validDay } from '../model.mjs';

const execFileAsync = promisify(execFile);
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const OUTDATED_HELPER = 'The Apple Reminders helper on this Mac is older than Counterphase. Rebuild it, then try again.';

export const DEFAULT_HELPER_BUNDLE = fileURLToPath(
  new URL('../../../../helpers/CounterphaseReminders.app', import.meta.url),
);
export const REMINDERS_SOCKET_DIR = 'rem';
export const REMINDERS_SOCKET_NAME = 's';
const LAUNCH_WAIT_MS = 5_000;
const RPC_TIMEOUT_MS = 15_000;
const CONNECT_PROMPT_TIMEOUT_MS = 90_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export const APPLE_REMINDERS_MESSAGES = Object.freeze({
  notAsked: 'Read and update your Apple Reminders on this Mac. Permission is asked only when you click Connect.',
  waiting: 'Waiting for macOS Reminders permission… Allow Counterphase Reminders in the system prompt.',
  denied: 'Reminders access was denied. Open System Settings › Privacy & Security › Reminders and allow Counterphase Reminders, then click Try again.',
  restricted: 'Reminders access is restricted on this Mac by system policy.',
  unsupported: 'Apple Reminders is only available on macOS.',
});

export class AppleRemindersError extends Error {
  /** @param {'not_authorized' | 'not_found' | 'invalid' | 'unavailable' | 'timeout' | 'failed' | 'outdated'} kind @param {string} message @param {{ state?: string }} [extra] */
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'AppleRemindersError';
    this.kind = kind;
    this.state = extra.state || '';
  }
}

export function isHelperBundlePresent(bundlePath = DEFAULT_HELPER_BUNDLE, platform = process.platform) {
  if (platform !== 'darwin' || !bundlePath) return false;
  try {
    return fsSync.existsSync(path.join(bundlePath, 'Contents', 'MacOS', 'counterphase-reminders'));
  } catch {
    return false;
  }
}

/** Maps a helper reminder record into the shared ExternalTask shape. */
export function mapAppleReminderTask(raw, { nowMs = Date.now(), zone, isPrivate = false, items } = {}) {
  const remoteId = typeof raw?.id === 'string' ? raw.id.trim() : '';
  if (!remoteId) return null;
  const title = cleanTaskTitle(raw?.title || '');
  if (!title) return null;
  const note = cleanTaskNote(raw?.note || '');
  const dueDay = validDay(raw?.dueDay);
  const dueTime = typeof raw?.dueTime === 'string' && /^\d{2}:\d{2}$/.test(raw.dueTime) ? raw.dueTime : null;
  const dueAt = Number.isFinite(raw?.dueAtMs) ? Number(raw.dueAtMs) : null;
  const listId = typeof raw?.listId === 'string' ? raw.listId.trim() : '';
  const listName = typeof raw?.listName === 'string' ? raw.listName.replace(/\s+/gu, ' ').trim().slice(0, 80) : '';

  return enrichTask({
    id: `apple-reminders:${remoteId}`,
    provider: 'apple-reminders',
    providerLabel: 'Apple Reminders',
    accountId: 'apple-reminders',
    remoteId,
    title,
    ...(note ? { note } : {}),
    dueDay,
    dueTime,
    dueAt,
    recurring: Boolean(raw?.recurring),
    project: listName,
    projectId: listId,
    done: Boolean(raw?.done),
    url: '',
    private: Boolean(isPrivate),
    ...(Array.isArray(items) && items.length ? { items } : {}),
  }, nowMs, zone);
}

async function defaultLaunchHelper(bundlePath, socketPath) {
  await execFileAsync('/usr/bin/open', ['-g', '-j', '-a', bundlePath, '--args', '--socket', socketPath], {
    timeout: 10_000,
  });
}

function sendOverUnixSocket(socketPath, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer = '';
    const socket = net.createConnection({ path: socketPath });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new AppleRemindersError('timeout', 'Counterphase Reminders took too long to answer.'));
    }, timeoutMs);

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(value);
    };

    socket.on('connect', () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (Buffer.byteLength(buffer, 'utf8') > MAX_RESPONSE_BYTES) {
        finish(new AppleRemindersError('failed', 'Counterphase Reminders sent an unexpectedly large response.'));
        return;
      }
      const nl = buffer.indexOf('\n');
      if (nl >= 0) {
        const line = buffer.slice(0, nl);
        try {
          finish(null, JSON.parse(line));
        } catch {
          finish(new AppleRemindersError('failed', 'Could not read the answer from Counterphase Reminders.'));
        }
      }
    });
    socket.on('end', () => {
      if (settled) return;
      const trimmed = buffer.trim();
      if (!trimmed) {
        finish(new AppleRemindersError('unavailable', 'Counterphase Reminders closed before answering.'));
        return;
      }
      try {
        finish(null, JSON.parse(trimmed));
      } catch {
        finish(new AppleRemindersError('failed', 'Could not read the answer from Counterphase Reminders.'));
      }
    });
    socket.on('error', (err) => {
      finish(err);
    });
  });
}

async function waitForSocket(socketPath, deadlineMs) {
  while (Date.now() < deadlineMs) {
    if (fsSync.existsSync(socketPath)) return true;
    await new Promise((r) => setTimeout(r, 40));
  }
  return fsSync.existsSync(socketPath);
}

/**
 * @param {{
 *   dataDir?: string,
 *   platform?: NodeJS.Platform,
 *   bundlePath?: string,
 *   socketPath?: string,
 *   available?: boolean,
 *   launchHelper?: (bundlePath: string, socketPath: string) => Promise<void>,
 *   sendCommand?: (payload: any, opts?: { launchIfNeeded?: boolean, timeoutMs?: number }) => Promise<any>,
 * }} [options]
 */
export function createAppleRemindersProvider({
  dataDir = '',
  platform = process.platform,
  bundlePath = DEFAULT_HELPER_BUNDLE,
  socketPath: explicitSocketPath = '',
  available: explicitAvailable,
  launchHelper = defaultLaunchHelper,
  sendCommand: customSendCommand,
} = {}) {
  const supported = platform === 'darwin';
  const available = explicitAvailable !== undefined
    ? Boolean(supported && explicitAvailable)
    : isHelperBundlePresent(bundlePath, platform);

  async function ensureSocketPath() {
    if (explicitSocketPath) return explicitSocketPath;
    if (!dataDir) {
      throw new AppleRemindersError('unavailable', 'Counterphase data directory is not available for the Reminders helper.');
    }
    const dir = path.join(dataDir, REMINDERS_SOCKET_DIR);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.chmod(dir, 0o700);
    return path.join(dir, REMINDERS_SOCKET_NAME);
  }

  async function callHelper(payload, { launchIfNeeded = true, timeoutMs = RPC_TIMEOUT_MS } = {}) {
    if (!supported) {
      throw new AppleRemindersError('unavailable', APPLE_REMINDERS_MESSAGES.unsupported);
    }
    if (!available) {
      throw new AppleRemindersError('unavailable', 'Counterphase Reminders helper is not built in this copy.');
    }
    if (customSendCommand) {
      return customSendCommand(payload, { launchIfNeeded, timeoutMs });
    }
    const sockPath = await ensureSocketPath();
    try {
      return await sendOverUnixSocket(sockPath, payload, timeoutMs);
    } catch (err) {
      const code = err?.code;
      const canLaunch = launchIfNeeded && (code === 'ENOENT' || code === 'ECONNREFUSED');
      if (!canLaunch) {
        if (err instanceof AppleRemindersError) throw err;
        throw new AppleRemindersError('unavailable', 'Could not reach the Counterphase Reminders helper.');
      }
      await launchHelper(bundlePath, sockPath);
      const ready = await waitForSocket(sockPath, Date.now() + LAUNCH_WAIT_MS);
      if (!ready) {
        throw new AppleRemindersError('unavailable', 'Counterphase Reminders helper did not start in time.');
      }
      try {
        return await sendOverUnixSocket(sockPath, payload, timeoutMs);
      } catch (retryErr) {
        if (retryErr instanceof AppleRemindersError) throw retryErr;
        throw new AppleRemindersError('unavailable', 'Could not reach the Counterphase Reminders helper.');
      }
    }
  }

  function unwrap(res, fallbackMessage) {
    if (res && res.ok) return res;
    const code = res?.error || 'failed';
    const state = typeof res?.state === 'string' ? res.state : '';
    if (code === 'not_authorized') {
      const msg = state === 'denied'
        ? APPLE_REMINDERS_MESSAGES.denied
        : state === 'restricted'
          ? APPLE_REMINDERS_MESSAGES.restricted
          : 'Apple Reminders permission is needed first.';
      throw new AppleRemindersError('not_authorized', msg, { state });
    }
    if (code === 'not_found') {
      throw new AppleRemindersError('not_found', res?.message || 'That reminder is no longer in Apple Reminders.');
    }
    if (code === 'unsupported_command') {
      throw new AppleRemindersError('outdated', OUTDATED_HELPER);
    }
    if (code === 'invalid_request') {
      throw new AppleRemindersError('invalid', res?.message || 'That reminder request was not valid.');
    }
    throw new AppleRemindersError('failed', res?.message || fallbackMessage);
  }

  function cleanRemoteId(remoteId) {
    const clean = String(remoteId || '').trim();
    if (!clean) throw new AppleRemindersError('invalid', 'That reminder id is not valid.');
    return clean;
  }

  function appleDue(dueDay, dueTime, zone) {
    if (!validDay(dueDay) || (dueTime && !TIME_RE.test(dueTime))) throw new AppleRemindersError('invalid', 'Choose a valid date and time, or leave them blank.');
    return { dueDay, ...(dueTime ? { dueTime } : {}), ...(zone ? { zone } : {}) };
  }

  return {
    id: 'apple-reminders',
    label: 'Apple Reminders',
    platform,
    supported,
    available,
    bundlePath,
    note: !supported
      ? APPLE_REMINDERS_MESSAGES.unsupported
      : available
        ? APPLE_REMINDERS_MESSAGES.notAsked
        : '',

    /** Requests macOS Reminders permission (only on person's Connect click) and returns authoritative state. */
    async requestAccess() {
      const res = unwrap(
        await callHelper({ cmd: 'status', request: true }, { launchIfNeeded: true, timeoutMs: CONNECT_PROMPT_TIMEOUT_MS }),
        'Could not check Apple Reminders permission.',
      );
      return { state: res.state || 'not-asked' };
    },

    /** Checks status without prompting (never launches helper unless already running if launchIfNeeded is false). */
    async checkStatus({ launchIfNeeded = false } = {}) {
      const res = unwrap(
        await callHelper({ cmd: 'status', request: false }, { launchIfNeeded }),
        'Could not check Apple Reminders permission.',
      );
      return { state: res.state || 'not-asked' };
    },

    /** Lists reminder lists and open tasks due overdue, today, or within the next 7 days. */
    async fetchTasks({ nowMs = Date.now(), zone, isPrivate = false, privateRemoteIds = new Set(), linkedByRemoteId = new Map() } = {}) {
      const res = unwrap(
        await callHelper({ cmd: 'list', daysAhead: 7, ...(zone ? { zone } : {}) }, { launchIfNeeded: true }),
        'Could not read Apple Reminders.',
      );
      const lists = Array.isArray(res.lists)
        ? res.lists
          .map((one) => ({
            id: String(one?.id || '').trim(),
            name: String(one?.name || '').replace(/\s+/gu, ' ').trim().slice(0, 80),
            isInbox: Boolean(one?.isDefault),
          }))
          .filter((one) => one.id && one.name)
        : [];
      const rawTasks = Array.isArray(res.tasks) ? res.tasks : [];
      const tasks = [];
      const seen = new Set();
      for (const row of rawTasks) {
        if (row?.done) continue;
        const remoteId = String(row?.id || '').trim();
        if (!remoteId || seen.has(remoteId)) continue;
        seen.add(remoteId);
        const mapped = mapAppleReminderTask(row, {
          nowMs,
          zone,
          isPrivate: Boolean(isPrivate || privateRemoteIds.has(remoteId)),
          items: linkedByRemoteId.get(remoteId),
        });
        if (mapped) tasks.push(mapped);
      }
      return { lists, tasks: sortTasks(tasks) };
    },

    /** Completes a reminder once. Never retried automatically. */
    async completeTask({ remoteId }) {
      const cleanId = String(remoteId || '').trim();
      if (!cleanId) throw new AppleRemindersError('invalid', 'That reminder id is not valid.');
      const res = unwrap(
        await callHelper({ cmd: 'complete', id: cleanId }, { launchIfNeeded: true }),
        'Could not complete that reminder.',
      );
      return { ok: true, recurring: Boolean(res.recurring) };
    },

    /** Takes a completion back. */
    async reopenTask({ remoteId }) {
      unwrap(await callHelper({ cmd: 'uncomplete', id: cleanRemoteId(remoteId) }, { launchIfNeeded: true }), 'Could not open that reminder again.');
      return { ok: true };
    },

    /** Changes only what is given. `dueDay: null` takes the date and its alert away. */
    async updateTask({ remoteId, title, note, dueDay, dueTime, zone }) {
      const payload = { cmd: 'update', id: cleanRemoteId(remoteId) };
      if (title !== undefined) {
        payload.title = cleanTaskTitle(title);
        if (!payload.title) throw new AppleRemindersError('invalid', 'Give the reminder a title.');
      }
      if (note !== undefined) payload.note = cleanTaskNote(note);
      if (dueDay === null) payload.clearDue = true;
      else if (dueDay !== undefined) Object.assign(payload, appleDue(dueDay, dueTime, zone));
      unwrap(await callHelper(payload, { launchIfNeeded: true }), 'Could not change that reminder.');
      return { ok: true };
    },

    /** Deletes a reminder for good. */
    async removeTask({ remoteId }) {
      unwrap(await callHelper({ cmd: 'delete', id: cleanRemoteId(remoteId) }, { launchIfNeeded: true }), 'Could not delete that reminder.');
      return { ok: true };
    },

    /** Creates a reminder once. Never retried automatically. */
    async createTask({ title, note = '', dueDay = null, dueTime = null, projectId = '', nowMs = Date.now(), zone, isPrivate = false, items = [] }) {
      const cleanTitle = cleanTaskTitle(title);
      if (!cleanTitle) throw new AppleRemindersError('invalid', 'Give the reminder a title before adding it.');
      const cleanNote = cleanTaskNote(note);
      const validDue = dueDay ? validDay(dueDay) : null;
      if (dueDay && !validDue) throw new AppleRemindersError('invalid', 'Choose a valid due date, or leave it blank.');
      const due = validDue ? appleDue(validDue, dueTime, zone) : {};
      const res = unwrap(
        await callHelper({
          cmd: 'create',
          title: cleanTitle,
          ...(cleanNote ? { note: cleanNote } : {}),
          ...due,
          ...(projectId ? { listId: projectId } : {}),
          ...(zone ? { zone } : {}),
        }, { launchIfNeeded: true }),
        'Could not add that reminder to Apple Reminders.',
      );
      const mapped = res.task && mapAppleReminderTask(res.task, { nowMs, zone, isPrivate, items });
      return mapped || enrichTask({
        id: `apple-reminders:${res.id || `local-${nowMs}`}`,
        provider: 'apple-reminders',
        providerLabel: 'Apple Reminders',
        accountId: 'apple-reminders',
        remoteId: String(res.id || ''),
        title: cleanTitle,
        ...(cleanNote ? { note: cleanNote } : {}),
        dueDay: validDue,
        dueTime: due.dueTime || null,
        dueAt: null,
        recurring: false,
        project: '',
        projectId: projectId || '',
        done: false,
        url: '',
        private: Boolean(isPrivate),
        ...(items.length ? { items } : {}),
      }, nowMs, zone);
    },
  };
}
