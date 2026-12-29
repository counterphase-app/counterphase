/**
 * Save items (articles, mail, videos, episodes, posts, notes) to a local notes folder or Obsidian vault.
 * - Writes on the same computer only (person door only).
 * - Non-destructive updates: never overwrites edits the person made in the file.
 * - The folder is kept for each computer, and no folder is ever created.
 * - Safe filenames, stays inside chosen folder, refuses symlinks out of folder.
 * - Queues saves when the folder is temporarily away and flushes when it returns.
 * - Private items allowed, with a one-time notice that other programs can read the folder.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';

import { EVENTS } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { cleanParagraphs } from '../../text.mjs';
import { documentFileName } from '../../../src/shared/noteDocument.js';
import { computerId } from './computer.mjs';
import { folderFor, folderHint, inspectFolder, listSubfolders, normalizeLocalFolder, NOT_HERE, obsidianUriFor, safeTargetPath } from './folder.mjs';
import { isNoteOf, mergeKnowledgeMarkdown, renderKnowledgeMarkdown, safeFileName } from './format.mjs';
import { isItemOpenForAgent } from '../ai/agent-first.mjs';
import { directionTo } from '../../../src/places/settings/table.js';

const FORMAT = 'counterphase-knowledge-1';
const MAX_SUMMARY = 20_000;
const MAX_DOCUMENT = 200_000;
const MAX_PROPOSALS = 20;
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const conflict = (message) => new CounterphaseError(message, 'conflict');
const notFound = (message) => new CounterphaseError(message, 'not_found');

function cleanSummary(raw) {
  return typeof raw === 'string' ? cleanParagraphs(raw).slice(0, MAX_SUMMARY) : '';
}

function normalize(raw) {
  return {
    folders: isRecord(raw?.folders) ? raw.folders : {},
    warnedPrivate: raw?.warnedPrivate === true,
    saved: isRecord(raw?.saved) ? raw.saved : {},
    pending: Array.isArray(raw?.pending) ? raw.pending.filter((id) => typeof id === 'string') : [],
    proposals: Array.isArray(raw?.proposals)
      ? raw.proposals.filter((p) => isRecord(p) && typeof p.id === 'string' && typeof p.itemId === 'string')
      : [],
  };
}

/** @returns {import('../../contract.mjs').ServerModule}   `computer` and `isWsl` are for tests. */
export function createKnowledgeModule({ computer = computerId, isWsl } = {}) {
  return { id: 'knowledge', start: (ctx) => startKnowledge(ctx, { computer, isWsl }) };
}
export default createKnowledgeModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function startKnowledge(ctx, { computer, isWsl }) {
  const { settings, store, doors, request, now } = ctx;
  const raw = await settings.read().catch(() => null);
  let data = normalize(raw);
  const here = await computer();
  const hint = folderHint({ isWsl });
  const folderHere = () => data.folders[here] || '';
  /** Other computers have a folder and this one has none. */
  const isElsewhere = () => !Object.hasOwn(data.folders, here) && Object.keys(data.folders).length > 0;
  const noFolder = () => conflict(isElsewhere() ? `${NOT_HERE} Choose one in Settings.` : 'Choose a notes folder first in Settings.');
  let folderState = null;

  async function persist() {
    await settings.write({ format: FORMAT, ...data });
    store.touch();
  }

  // One folder for every computer, as it was kept before: it becomes this computer's.
  const before = folderFor(raw, here);
  if (typeof raw?.folder === 'string' && raw.folder) {
    data = { ...data, folders: { ...data.folders, [here]: before } };
    await persist();
  }
  folderState = await inspectFolder(folderHere());

  async function highlightsFor(itemId) {
    try {
      const res = await request('GET', '/api/reading/highlights', undefined, 'person');
      const all = Array.isArray(res?.highlights) ? res.highlights : [];
      return all.filter((h) => h.item === itemId);
    } catch {
      return [];
    }
  }

  /** The whole article, when it is stored here: the file keeps it, and nothing is fetched for that. */
  async function articleOf(itemId) {
    try {
      const { text = '' } = await request('GET', `/api/reading/article?${new URLSearchParams({ id: itemId, kept: '1' })}`, undefined, 'person');
      return text;
    } catch {
      return '';
    }
  }

  /**
   * What a save writes, built once for the preview, the save and the download, so all three are the same file. The summary
   * is one the person already has (or asked for with Summarise); none for a private item, a note or one kept from the AI.
   */
  async function compose(item, { summaryOverride = '', folder = folderState } = {}) {
    const highlights = await highlightsFor(item.id);
    const article = item.kind !== 'reading' ? '' : await articleOf(item.id);
    const decorated = (await ctx.listView?.(doors.person).catch(() => []))?.find((one) => one.id === item.id);
    const isPrivate = Boolean(item.private || decorated?.private || store.privacy?.isPrivate?.(item.id));
    const isOpen = !isPrivate && isItemOpenForAgent(decorated ? { ...item, ...decorated } : item, { store });
    const own = decorated?.contextSummary?.text || decorated?.overview || (decorated?.summaryBy && decorated?.gist) || (item.summaryBy && item.gist) || '';
    const summary = isOpen ? (summaryOverride || cleanSummary(own)) : '';
    const note = item.kind === 'note' ? (item.body || '') : (item.userNote || item.state?.userNote || decorated?.userNote || '');
    const record = data.saved[item.id];
    let fileName = record?.fileName || safeFileName(item);
    let target = '';
    let existingText = null;
    if (folder.isAvailable) {
      // A file of that name that Counterphase did not write for this item is never written over: the save takes the next name.
      for (let n = 1; n < 100; n += 1) {
        const name = n === 1 ? fileName : fileName.replace(/\.md$/, ` ${n}.md`);
        const checked = await safeTargetPath(folder.realFolder, name);
        if (!checked.ok) throw invalid(checked.message);
        let text = null;
        try {
          text = await fs.readFile(checked.target, 'utf8');
        } catch (err) {
          if (err?.code !== 'ENOENT') throw conflict('Could not read the existing note in your notes folder.');
        }
        if (text === null || (record?.fileName === name && isNoteOf(text, item.id))) {
          fileName = name;
          target = checked.target;
          existingText = text;
          break;
        }
      }
      if (!target) throw conflict('Too many notes with this name in your notes folder.');
    }
    const fresh = () => renderKnowledgeMarkdown({ item: decorated ? { ...item, ...decorated } : item, summary, highlights, note, article });
    const merged = existingText === null ? null : mergeKnowledgeMarkdown(existingText, { summary, highlights, note, article }, record?.hashes || {});
    return {
      fileName, target, isPrivate, summary, isNew: existingText === null,
      content: merged ? merged.content : fresh(),
      keptEdits: Boolean(merged?.keptEdits),
    };
  }

  async function writeItem(item, { summaryOverride = '', createOnly = false } = {}) {
    folderState = await inspectFolder(folderHere());
    if (!folderState.isAvailable) {
      if (createOnly) throw conflict(`${NOT_HERE} Choose a notes folder in Settings.`);
      if (!data.pending.includes(item.id)) {
        data = { ...data, pending: [...data.pending, item.id] };
        await persist();
      }
      return {
        ok: true,
        queued: true,
        message: `${NOT_HERE} The save waits until it returns, or choose another folder.`,
      };
    }

    const made = await compose(item, { summaryOverride });
    if (createOnly && !made.isNew) throw conflict('A note for this item already exists in your notes folder.');
    if (createOnly && (made.isPrivate || !doors.agents.listAll().has(item.id))) throw notFound('That item is no longer available to Ask.');
    try {
      // A new file is only ever created, so one that appeared meanwhile is not written over.
      await fs.writeFile(made.target, made.content, { encoding: 'utf8', flag: made.isNew ? 'wx' : 'w' });
    } catch (err) {
      if (err?.code === 'EEXIST') throw conflict(createOnly ? 'A note for this item already exists in your notes folder.' : 'A file with this name appeared in your notes folder. Save again to use another name.');
      throw err;
    }
    const { fileName } = made;
    const obsidianUri = folderState.isObsidian ? obsidianUriFor(folderState.vaultName, fileName) : '';
    const record = {
      fileName,
      savedAt: now(),
      hasSummary: Boolean(made.summary),
      obsidianUri,
    };
    data = {
      ...data,
      saved: { ...data.saved, [item.id]: record },
      pending: data.pending.filter((id) => id !== item.id),
    };
    await persist();
    // No summary is asked for here: the file has one only when the person has it already, or asks with Summarise.
    return {
      ok: true,
      queued: false,
      updated: !made.isNew,
      fileName,
      isObsidian: folderState.isObsidian,
      obsidianUri,
      hasSummary: record.hasSummary,
      keptEdits: made.keptEdits,
    };
  }

  /** A text of its own, always as a new file: nothing that is there is written over. */
  async function writeText({ title, content }) {
    folderState = await inspectFolder(folderHere());
    if (!folderState.isAvailable) throw conflict(`${NOT_HERE} Choose a notes folder in Settings.`);
    const wanted = documentFileName(title, now());
    for (let n = 1; n < 100; n += 1) {
      const fileName = n === 1 ? wanted : wanted.replace(/\.md$/, ` ${n}.md`);
      const checked = await safeTargetPath(folderState.realFolder, fileName);
      if (!checked.ok) throw invalid(checked.message);
      try {
        await fs.writeFile(checked.target, content, { encoding: 'utf8', flag: 'wx' });
        return { ok: true, fileName, isObsidian: folderState.isObsidian, obsidianUri: folderState.isObsidian ? obsidianUriFor(folderState.vaultName, fileName) : '' };
      } catch (err) {
        if (err?.code !== 'EEXIST') throw conflict('Could not write to your notes folder. Check that it allows changes.');
      }
    }
    throw conflict('Too many notes with this name in your notes folder.');
  }

  async function flushPending() {
    folderState = await inspectFolder(folderHere());
    if (!folderState.isAvailable || !data.pending.length) {
      return { flushed: 0, remaining: data.pending.length, isAvailable: folderState.isAvailable };
    }
    let flushed = 0;
    for (const id of [...data.pending]) {
      const item = doors.person.getItem(id);
      if (!item) {
        data = { ...data, pending: data.pending.filter((one) => one !== id) };
        continue;
      }
      const res = await writeItem(item);
      if (res.ok && !res.queued) flushed += 1;
    }
    await persist();
    return { flushed, remaining: data.pending.length, isAvailable: folderState.isAvailable };
  }

  function personStatus() {
    const publicSaved = Object.fromEntries(
      Object.entries(data.saved).map(([id, { fileName, savedAt, hasSummary, obsidianUri }]) => [id, { fileName, savedAt, hasSummary, obsidianUri }]),
    );
    return {
      folder: folderHere(),
      isElsewhere: isElsewhere(),
      hint,
      isAvailable: folderState.isAvailable,
      isObsidian: folderState.isObsidian,
      vaultName: folderState.vaultName,
      warnedPrivate: data.warnedPrivate,
      saved: publicSaved,
      pendingCount: data.pending.length,
      proposals: data.proposals.map(({ id, itemId, title, summary, by, at }) => ({
        id,
        itemId,
        title,
        hasSummary: Boolean(summary),
        by,
        at,
      })),
    };
  }

  const dropProposals = ({ ids = [] } = {}) => {
    if (!ids.length || !data.proposals.length) return;
    const drop = new Set(ids);
    const next = data.proposals.filter((p) => !drop.has(p.itemId));
    if (next.length !== data.proposals.length) {
      data = { ...data, proposals: next };
      void persist();
    }
  };
  const listeners = { [EVENTS.madePrivate]: dropProposals, [EVENTS.sourceRemoved]: dropProposals };
  for (const [name, listener] of Object.entries(listeners)) store.events?.on?.(name, listener);

  return {
    routes: [
      {
        method: 'GET',
        path: '/api/knowledge/status',
        door: 'person',
        async handle() {
          folderState = await inspectFolder(folderHere());
          return { body: { ok: true, ...personStatus() } };
        },
      },
      {
        method: 'POST',
        path: '/api/knowledge/folder',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body)) throw invalid('Expected a JSON object.');
          const parsed = normalizeLocalFolder(body.folder ?? '', { hint });
          if (!parsed.ok) throw invalid(parsed.message);
          data = { ...data, folders: { ...data.folders, [here]: parsed.folder } };
          folderState = await inspectFolder(folderHere());
          await persist();
          if (folderState.isAvailable && data.pending.length) await flushPending();
          return { body: { ok: true, ...personStatus() } };
        },
      },
      {
        // For the person's "Choose…" window: the names of the folders in one folder. Not on the agents' door, not in MCP.
        method: 'POST',
        path: '/api/knowledge/browse',
        door: 'person',
        async handle({ body, by }) {
          if (by !== 'person') throw new CounterphaseError('Only you can look through folders, on the page.', 'conflict');
          if (!isRecord(body) || (body.path !== undefined && typeof body.path !== 'string')) throw invalid('Name a folder.');
          const listed = await listSubfolders(body.path);
          if (!listed.ok) throw invalid(listed.message);
          return { body: listed };
        },
      },
      {
        method: 'POST',
        path: '/api/knowledge/save',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.id !== 'string' || !body.id) throw invalid('Name the item to save.');
          if (!folderHere()) throw noFolder();
          const item = doors.person.getItem(body.id);
          if (!item) throw notFound('That item is no longer there.');
          const isPrivate = Boolean(item.private || store.privacy?.isPrivate?.(item.id));
          if (isPrivate && !data.warnedPrivate && body.confirmPrivate !== true) {
            return {
              body: {
                ok: true,
                needsPrivateWarning: true,
                message: 'This item is private. Saving it to your notes folder writes a plain Markdown file that other programs on this computer can read.',
              },
            };
          }
          if (isPrivate && body.confirmPrivate === true && !data.warnedPrivate) {
            data = { ...data, warnedPrivate: true };
            await persist();
          }
          const summary = cleanSummary(body.summary);
          const result = await writeItem(item, { summaryOverride: summary, createOnly: body.createOnly === true });
          return { body: { ...result, ...personStatus() } };
        },
      },
      {
        // A text that the person sees in full on the page: an answer of Ask, or a detailed note. Only their press gets here.
        method: 'POST',
        path: '/api/knowledge/save-text',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.title !== 'string' || !body.title.trim() || typeof body.content !== 'string' || !body.content.trim()) throw invalid('There is no text to save.');
          if (body.content.length > MAX_DOCUMENT) throw invalid('That text is too long for one note.');
          if (!folderHere()) throw noFolder();
          if (typeof body.id === 'string' && store.privacy?.isPrivate?.(body.id)) throw conflict('This item is private now, so text that an AI wrote about it is not saved.');
          return { body: await writeText({ title: body.title.slice(0, 300), content: body.content }) };
        },
      },
      {
        // The file a save would write, or the download, word for word, before anything is written.
        method: 'POST',
        path: '/api/knowledge/preview',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.id !== 'string' || !body.id) throw invalid('Name the item.');
          const item = doors.person.getItem(body.id);
          if (!item) throw notFound('That item is no longer there.');
          folderState = await inspectFolder(folderHere());
          const made = await compose(item, { summaryOverride: cleanSummary(body.summary) });
          return { body: {
            ok: true, fileName: made.fileName, content: made.content, isNew: made.isNew, hasSummary: Boolean(made.summary),
            isPrivate: made.isPrivate, folder: folderHere(), isAvailable: folderState.isAvailable, isObsidian: folderState.isObsidian,
            wasSaved: Boolean(data.saved[item.id]),
          } };
        },
      },
      {
        method: 'POST',
        path: '/api/knowledge/propose',
        door: 'agents',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.id !== 'string' || !body.id) throw invalid('Name the item to save.');
          const item = doors.agents.getItem(body.id);
          if (!item) throw notFound('That item is no longer there.');
          const summary = cleanSummary(body.summary);
          folderState = await inspectFolder(folderHere());
          const proposalId = `kp-${crypto.randomBytes(6).toString('hex')}`;
          const proposal = {
            id: proposalId,
            itemId: item.id,
            title: String(item.title || 'Untitled').replace(/[\r\n]+/g, ' ').trim().slice(0, 200),
            ...(summary ? { summary } : {}),
            by: typeof body.by === 'string' && body.by.trim() ? body.by.trim().slice(0, 60) : 'agent',
            at: now(),
          };
          data = {
            ...data,
            proposals: [proposal, ...data.proposals.filter((p) => p.itemId !== item.id)].slice(0, MAX_PROPOSALS),
          };
          await persist();
          const needsFolder = !folderHere();
          return {
            body: {
              ok: true,
              proposed: true,
              proposalId,
              needsFolder,
              isObsidian: folderState.isObsidian,
              hasSummary: Boolean(summary),
              message: needsFolder
                ? `No notes folder is set. The person can choose one in ${directionTo('data.notesFolder')}, then confirm the save.`
                : folderState.isObsidian
                  ? 'Waiting for the person to confirm the save to Obsidian.'
                  : 'Waiting for the person to confirm the save to their notes folder.',
            },
          };
        },
      },
      {
        method: 'POST',
        path: '/api/knowledge/confirm',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.proposalId !== 'string' || !body.proposalId) throw invalid('Name the save request to confirm.');
          const proposal = data.proposals.find((p) => p.id === body.proposalId);
          if (!proposal) throw notFound('That save request is no longer waiting.');
          if (!folderHere()) throw noFolder();
          const item = doors.person.getItem(proposal.itemId);
          if (!item) {
            data = { ...data, proposals: data.proposals.filter((p) => p.id !== proposal.id) };
            await persist();
            throw notFound('That item is no longer there.');
          }
          const isPrivate = Boolean(item.private || store.privacy?.isPrivate?.(item.id));
          if (isPrivate && !data.warnedPrivate && body.confirmPrivate !== true) {
            return {
              body: {
                ok: true,
                needsPrivateWarning: true,
                message: 'This item is private. Saving it to your notes folder writes a plain Markdown file that other programs on this computer can read.',
              },
            };
          }
          if (isPrivate && body.confirmPrivate === true && !data.warnedPrivate) {
            data = { ...data, warnedPrivate: true };
            await persist();
          }
          const result = await writeItem(item, proposal.summary ? { summaryOverride: proposal.summary } : {});
          data = { ...data, proposals: data.proposals.filter((p) => p.id !== proposal.id) };
          await persist();
          return { body: { ...result, ...personStatus() } };
        },
      },
      {
        method: 'POST',
        path: '/api/knowledge/decline',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.proposalId !== 'string' || !body.proposalId) throw invalid('Name the save request to decline.');
          data = { ...data, proposals: data.proposals.filter((p) => p.id !== body.proposalId) };
          await persist();
          return { body: { ok: true, ...personStatus() } };
        },
      },
      {
        method: 'POST',
        path: '/api/knowledge/retry',
        door: 'person',
        async handle() {
          const result = await flushPending();
          return { body: { ok: true, ...result, ...personStatus() } };
        },
      },
    ],
    status(door) {
      if (door?.name !== 'person') return undefined;
      return personStatus();
    },
    stop() {
      for (const [name, listener] of Object.entries(listeners)) store.events?.off?.(name, listener);
    },
  };
}
