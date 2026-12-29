/** How long things stay, what was done with them, and getting back what is gone. */
import fs from 'node:fs/promises';
import path from 'node:path';

import { deleteOwnFiles, forgetPasswords } from '../../commands/delete-data.mjs';
import { collectExport } from '../../commands/export.mjs';
import { findInstallRoot } from '../../commands/running-server.mjs';
import { createCredentialStore } from '../../credentials.mjs';
import { BACKUP_FILE } from '../../database.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { zip } from '../../zip.mjs';
import { MAX_NOTE_CHARS } from '../../feed-store.mjs';
import { createFind } from './find.mjs';
import { folderSize } from './space.mjs';
import { DAY_CHOICES } from './limits.mjs';
import { finish, look, putBack, putInPlace } from './restore.mjs';

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/** What the person types, so that this is never one wrong click. */
const DELETE_WORDS = 'delete everything';

/** @param {{ credentials?: ReturnType<typeof createCredentialStore> }} [options]   For tests @returns {import('../../contract.mjs').ServerModule} */
export const createKeepModule = ({ credentials } = {}) => ({ id: 'keep', start: (ctx) => startKeep(ctx, credentials) });
export default createKeepModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx @param {ReturnType<typeof createCredentialStore>} [credentials] */
async function startKeep(ctx, credentials = createCredentialStore({ dataDir: ctx.dataDir })) {
  const { store } = ctx;
  const { find, show } = createFind(ctx);

  function setLimits({ body }) {
    const names = Object.keys(body);
    if (!names.length || !names.every((name) => ['mailDays', 'feedDays'].includes(name) && DAY_CHOICES.includes(body[name]))) {
      throw invalid(`Choose ${DAY_CHOICES.join(', ')} days.`);
    }
    store.setLimits(body);
    return { ok: true, limits: store.getLimits() };
  }

  const requireNumber = (n) => {
    if (!Number.isSafeInteger(n)) throw invalid('Say which change.');
    return n;
  };

  /** What they saved or wrote on something of an account that is gone. */
  function changeOwn({ body: { id, note, saved } }) {
    if (typeof id !== 'string' || (note === undefined && saved === undefined) || (note !== undefined && (typeof note !== 'string' || note.length > MAX_NOTE_CHARS)) || (saved !== undefined && typeof saved !== 'boolean')) {
      throw invalid('Say what to change.');
    }
    if (!store.changeOwn(id, { note: note?.trim(), saved })) throw new CounterphaseError('That is no longer here.', 'not_found');
    return { ok: true, own: store.listOwn() };
  }

  /** What a page remembers itself, such as its history: which of these are still known here. */
  function listKnown({ body: { ids } }) {
    if (!Array.isArray(ids) || ids.length > 1000 || !ids.every((id) => typeof id === 'string')) throw invalid('Say which items.');
    return { ok: true, ids: ids.filter((id) => store.hasStoredItem(id) || store.isInHistory(id)) };
  }

  /** Newest first. `before` stays here: it can hold a whole note. */
  const listChanges = ({ door }) => ({
    ok: true,
    changes: door.listChanges().map(({ n, at, by, agent, kind, label, title, count, because, undone, isBlocked, deletedNote }) => ({
      n, at, by, kind, label, ...(agent ? { agent: ctx.agents?.nameOf(agent.id) || agent.name } : {}), ...(title ? { title } : {}), ...(count > 1 ? { count } : {}), ...(because ? { because } : {}),
      ...(undone ? { undone } : isBlocked ? { isBlocked } : {}), ...(deletedNote && !undone ? { canForget: true } : {}),
    })),
  });

  /** What can be made again is apart from what can't, because clearing the one is harmless. */
  async function listSpace() {
    const caches = await Promise.all((await ctx.listCaches()).map(async ({ id, name, note, size }) => ({ id, name, ...(note ? { note } : {}), bytes: await size() })));
    const attachBytes = await folderSize(path.join(ctx.dataDir, 'attachments'));
    const kinds = store.measure().map((kind) => (kind.id === 'mail' ? { ...kind, bytes: kind.bytes + attachBytes } : kind));
    const logFile = ctx.logFile || await findInstallRoot(import.meta.url).then((root) => (root ? path.join(root, 'logs', 'server.log') : null), () => null);
    const fileBytes = (file) => fs.stat(file).then(({ size }) => size, () => 0);
    const logBytes = logFile ? (await fileBytes(logFile)) + (await fileBytes(`${logFile}.old`)) : 0;
    const backupCopyBytes = await fileBytes(path.join(ctx.dataDir, BACKUP_FILE));
    const extras = [
      { id: 'backups', bytes: await folderSize(path.join(ctx.dataDir, 'backups')) },
      ...(backupCopyBytes ? [{ id: 'backupCopy', bytes: backupCopyBytes }] : []),
      { id: 'log', bytes: logBytes },
    ];
    return { ok: true, kinds: [...kinds, ...extras], caches };
  }
  async function clearCache({ body: { id, ids } }) {
    const available = await ctx.listCaches();
    const wanted = Array.isArray(ids) ? ids : [id];
    const matched = wanted.map((one) => available.find((c) => c.id === one)).filter(Boolean);
    if (!matched.length) throw invalid('Choose something that can be made again.');
    for (const cache of matched) await cache.clear();
    return listSpace();
  }

  function backups() {
    if (!ctx.backups || !ctx.replaceData) throw new CounterphaseError('Backups are not running.', 'unavailable');
    return ctx.backups;
  }
  const describeBackups = async () => ({ ok: true, ...(await backups().describe()), ...(ctx.lastReplacement?.() ? { replaced: ctx.lastReplacement() } : {}) });
  async function setBackups({ body: { on } }) {
    if (typeof on !== 'boolean') throw invalid('Say whether it is on.');
    await backups().setOn(on);
    if (on) await backups().daily();
    return describeBackups();
  }
  /** What can go wrong with the backup itself is found before the page is told to wait. */
  async function restore({ body: { id } }) {
    const backup = await backups().find(String(id));
    await look({ dataDir: ctx.dataDir, backup });
    // Also finishes what is still being deleted from the backups.
    await store.maintain();
    await backups().beforeRestore(backup.id);
    const { dataDir } = ctx;
    return () => void ctx.replaceData({ kind: 'restore', change: () => putInPlace({ dataDir, backup, at: ctx.now() }), undo: () => putBack(dataDir), finish: () => finish(dataDir) });
  }

  async function exportAll() {
    const { files, items, notes } = await collectExport({ dataDir: ctx.dataDir });
    const day = new Date(ctx.now()).toLocaleDateString('sv-SE');
    return { ok: true, name: `Counterphase ${day}.zip`, items, notes, file: zip(files, new Date(ctx.now())).toString('base64') };
  }

  /** Everything on this computer, backups and passwords included. No mailbox hears about it. */
  async function deleteAll({ body }) {
    if (typeof body.confirm !== 'string' || body.confirm.trim().toLowerCase() !== DELETE_WORDS) throw invalid(`Type “${DELETE_WORDS}” to go on.`);
    backups();
    const { dataDir } = ctx;
    return () => void ctx.replaceData({ kind: 'delete', async change() {
      await forgetPasswords({ dataDir, credentials });
      await deleteOwnFiles(dataDir, { isRunning: true });
    } });
  }

  const route = (method, name, door, work) => ({
    method, path: `/api/keep/${name}`, door,
    handle: async (request) => {
      if (method === 'POST' && !isRecord(request.body)) throw invalid('Expected a JSON object.');
      const answer = await work(request);
      // It starts when the page has its answer, because then nothing can be answered for a moment.
      return typeof answer === 'function' ? { status: 202, body: { ok: true }, after: answer } : { body: answer };
    },
  });
  return {
    routes: [
      route('POST', 'limits', 'person', setLimits),
      route('GET', 'find', 'caller', find),
      route('POST', 'show', 'person', show),
      route('POST', 'own', 'person', changeOwn),
      route('POST', 'known', 'person', listKnown),
      route('GET', 'changes', 'person', listChanges),
      route('POST', 'changes/undo', 'person', async ({ body, door }) => {
        await door.undoChange(requireNumber(body.n), (undo) => ctx.request('POST', undo.path, undo.body, 'person'));
        return listChanges({ door });
      }),
      route('POST', 'changes/forget', 'person', async ({ body, door }) => {
        await door.forgetChange(requireNumber(body.n));
        return listChanges({ door });
      }),
      route('GET', 'space', 'person', listSpace),
      route('POST', 'caches/clear', 'person', clearCache),
      route('POST', 'saved/clear', 'person', async () => ({ ok: true, cleared: await store.clearSaved() })),
      route('POST', 'history/clear', 'person', async () => {
        await store.clearHistory();
        return { ok: true };
      }),
      route('GET', 'backups', 'person', describeBackups),
      route('POST', 'backups/settings', 'person', setBackups),
      route('GET', 'backups/look', 'person', async ({ query }) => ({ ok: true, ...(await look({ dataDir: ctx.dataDir, backup: await backups().find(query.get('id') || '') })) })),
      route('POST', 'backups/restore', 'person', restore),
      route('GET', 'export', 'person', exportAll),
      route('POST', 'delete-all', 'person', deleteAll),
    ],
    // Notes on items of a removed account, for the person's own Find. They never go to an AI (search/smart.mjs).
    findable: () => {
      const own = store.listOwn().filter(({ note }) => note?.trim());
      return {
        key: JSON.stringify(own.map(({ id, note, noteUpdatedAt }) => [id, note.length, noteUpdatedAt])),
        list: () => own.map(({ id, title, source = '', note, noteUpdatedAt, removedAt }) => ({ id, kind: 'note', title, note, ownNote: note, hasNote: true, source, at: noteUpdatedAt || removedAt, isSourceGone: true })),
      };
    },
    // What the person saved or wrote is for the page alone, whatever the account was.
    status: (door) => ({ limits: store.getLimits(), ...(door?.name === 'person' ? { own: store.listOwn(), removedAt: store.getRemovedAt() } : {}) }),
  };
}
