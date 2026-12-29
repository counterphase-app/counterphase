/**
 * Private daily journal.
 * - Off until the person switches it on.
 * - Private from the start: never sent to AI, agents, phone or notices.
 * - Settings may open read-only access to the agent with an explicit choice
 *   (even then, pictures and audio are never sent — only text, links and transcripts).
 * - Optional local file copies: one Markdown file per day (YYYY-MM-DD.md) plus sibling attachments/,
 *   only created after the person says yes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import {
  canRevealLocalFolder,
  copyAttachmentToFolder,
  inspectJournalFolder,
  normalizeJournalFolder,
  removeAttachmentFromFolder,
  renderEntryMarkdown,
  revealLocalFolder,
  suggestJournalFolder,
  syncDayFile,
} from './files.mjs';
import {
  fetchLinkTitle,
  inspectAudio,
  MAX_AUDIO_PER_ENTRY,
  MAX_LINKS_PER_ENTRY,
  MAX_PICTURES_PER_ENTRY,
  MAX_TRANSCRIPT_CHARS,
  openJournalMediaStore,
  processPicture,
  safeAttachmentFileName,
  UPLOAD_BODY_BYTES,
  validateLinkUrl,
} from './media.mjs';
import { computerId } from '../knowledge/computer.mjs';
import { folderFor, inspectFolder } from '../knowledge/folder.mjs';
import { promptForDay } from './prompts.mjs';

const FORMAT = 'counterphase-journal-1';
const WINDOWS = ['morning', 'afternoon', 'evening', 'all'];
const MAX_TEXT = 10_000;
const MAX_UNDO = 30;
const MAX_STAGED = 40;
const BASE64_RE = /^[A-Za-z0-9+/\r\n]*={0,2}$/;

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const notFound = (message) => new CounterphaseError(message, 'not_found');
const forbidden = (message) => new CounterphaseError(message, 'not_allowed');
const conflict = (message) => new CounterphaseError(message, 'conflict');

function todayString(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function timeString(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function cleanText(value, max = MAX_TEXT) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').trim().slice(0, max);
}

function isDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isTime(value) {
  return typeof value === 'string' && /^\d{2}:\d{2}$/.test(value);
}

function normalizePicture(one) {
  if (!isRecord(one) || typeof one.id !== 'string' || typeof one.storedName !== 'string') return null;
  return {
    id: one.id,
    name: cleanLine(one.name || 'Picture', 120) || 'Picture',
    mimeType: typeof one.mimeType === 'string' ? one.mimeType : 'image/jpeg',
    ext: typeof one.ext === 'string' ? one.ext : 'jpg',
    bytes: Number.isFinite(one.bytes) ? one.bytes : 0,
    width: Number.isFinite(one.width) ? one.width : 0,
    height: Number.isFinite(one.height) ? one.height : 0,
    storedName: one.storedName,
    thumbName: typeof one.thumbName === 'string' ? one.thumbName : one.storedName,
    thumbMimeType: typeof one.thumbMimeType === 'string' ? one.thumbMimeType : (typeof one.mimeType === 'string' ? one.mimeType : 'image/jpeg'),
    fileName: typeof one.fileName === 'string' ? one.fileName : '',
  };
}

function normalizeAudio(one) {
  if (!isRecord(one) || typeof one.id !== 'string' || typeof one.storedName !== 'string') return null;
  return {
    id: one.id,
    name: cleanLine(one.name || 'Voice note', 120) || 'Voice note',
    mimeType: typeof one.mimeType === 'string' ? one.mimeType : 'audio/webm',
    ext: typeof one.ext === 'string' ? one.ext : 'webm',
    bytes: Number.isFinite(one.bytes) ? one.bytes : 0,
    durationSec: Number.isFinite(one.durationSec) ? one.durationSec : 0,
    transcript: cleanText(one.transcript || '', MAX_TRANSCRIPT_CHARS),
    storedName: one.storedName,
    fileName: typeof one.fileName === 'string' ? one.fileName : '',
  };
}

function normalizeLink(one) {
  if (!isRecord(one) || typeof one.id !== 'string' || typeof one.url !== 'string') return null;
  return {
    id: one.id,
    url: one.url,
    title: cleanLine(one.title || one.url, 200) || one.url,
  };
}

function hasEntryContent(entry) {
  return Boolean(entry.text || entry.pictures.length || entry.audio.length || entry.links.length);
}

function normalize(raw) {
  const entries = Array.isArray(raw?.entries)
    ? raw.entries
      .filter((one) => isRecord(one) && typeof one.id === 'string' && isDay(one.day))
      .map((one) => ({
        id: one.id,
        day: one.day,
        at: Number.isFinite(one.at) ? one.at : Date.now(),
        time: isTime(one.time) ? one.time : timeString(Number.isFinite(one.at) ? one.at : Date.now()),
        prompt: typeof one.prompt === 'string' ? one.prompt.slice(0, 200) : '',
        text: cleanText(one.text),
        pictures: Array.isArray(one.pictures) ? one.pictures.map(normalizePicture).filter(Boolean) : [],
        audio: Array.isArray(one.audio) ? one.audio.map(normalizeAudio).filter(Boolean) : [],
        links: Array.isArray(one.links) ? one.links.map(normalizeLink).filter(Boolean) : [],
      }))
      .filter(hasEntryContent)
    : [];
  const fileHashes = isRecord(raw?.fileHashes) ? raw.fileHashes : {};
  return {
    enabled: raw?.enabled === true,
    inviteDeclined: raw?.inviteDeclined === true,
    window: WINDOWS.includes(raw?.window) ? raw.window : 'all',
    showPrompt: raw?.showPrompt !== false,
    shareWithAgent: raw?.shareWithAgent === true,
    copyToFiles: raw?.copyToFiles === true,
    copyFolder: typeof raw?.copyFolder === 'string' ? raw.copyFolder : '',
    fileHashes,
    entries,
  };
}

function decodeBase64(text) {
  if (typeof text !== 'string' || !text.trim() || !BASE64_RE.test(text)) {
    throw invalid('Couldn’t open the journal attachment. Choose the file again.');
  }
  return Buffer.from(text, 'base64');
}

function publicPicture({ id, name, mimeType, ext, bytes, width, height, fileName }) {
  return { id, name, mimeType, ext, bytes, width, height, fileName };
}

function publicAudio({ id, name, mimeType, ext, bytes, durationSec, transcript, fileName }) {
  return { id, name, mimeType, ext, bytes, durationSec, transcript, fileName };
}

function publicEntry(entry) {
  return {
    id: entry.id,
    day: entry.day,
    at: entry.at,
    time: entry.time,
    prompt: entry.prompt,
    text: entry.text,
    pictures: entry.pictures.map(publicPicture),
    audio: entry.audio.map(publicAudio),
    links: entry.links.map(({ id, url, title }) => ({ id, url, title })),
  };
}

/** Formats all journal entries as Markdown, grouped by day (newest day first). */
export function exportJournalMarkdown(entries) {
  if (!entries.length) return '# Journal\n';
  const byDay = new Map();
  for (const entry of entries) {
    if (!byDay.has(entry.day)) byDay.set(entry.day, []);
    byDay.get(entry.day).push(entry);
  }
  const days = [...byDay.keys()].sort((a, b) => b.localeCompare(a));
  const sections = days.map((day) => {
    const items = byDay.get(day).sort((a, b) => a.at - b.at);
    const body = items.map((entry) => renderEntryMarkdown(entry, { includeAttachmentPaths: false })).join('\n\n');
    return `# ${day}\n\n${body}`;
  });
  return `${sections.join('\n\n---\n\n')}\n`;
}

/**
 * @param {{ revealFolder?: (folder: string) => Promise<void>, canRevealFolder?: () => boolean, copyPicture?: typeof import('../reading/picture-copy.mjs').copyAtWidth }} [options]   For tests
 * @returns {import('../../contract.mjs').ServerModule}
 */
export function createJournalModule(options = {}) {
  return { id: 'journal', start: (ctx) => startJournal(ctx, options) };
}
export default createJournalModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function startJournal(ctx, options = {}) {
  const { settings, store, now, dataDir, fetchFn } = ctx;
  const canReveal = options.canRevealFolder ? Boolean(options.canRevealFolder()) : canRevealLocalFolder();
  const doReveal = options.revealFolder || revealLocalFolder;
  const media = openJournalMediaStore(dataDir);

  let data = normalize(await settings.read().catch(() => null));
  /** @type {Map<string, { kind: 'picture' | 'audio', item: any, at: number }>} */
  const staged = new Map();
  /** @type {{ id: string, type: 'entry' | 'attachment', entry?: any, entryId?: string, kind?: 'picture' | 'audio' | 'link', attachment?: any, savedMedia: Record<string, Buffer> }[]} */
  const undoStack = [];

  async function readNotesFolder() {
    try {
      const raw = JSON.parse(await fs.readFile(path.join(dataDir, 'modules', 'knowledge.json'), 'utf8'));
      const folder = folderFor(raw, await computerId()).trim();
      // A folder of another computer is not suggested: saving under it would create folders that lead nowhere.
      if (folder && (await inspectFolder(folder)).isAvailable) return folder;
    } catch {
      // Notes folder not configured yet.
    }
    return '';
  }

  let suggestedFolder = suggestJournalFolder(await readNotesFolder());
  // Never creates the folder on startup; inspects only if already configured.
  let folderState = data.copyFolder
    ? await inspectJournalFolder(data.copyFolder, { create: false })
    : { ok: true, isAvailable: false, isObsidian: false, vaultName: '', realFolder: '', message: '' };

  async function refreshFolderInfo() {
    suggestedFolder = suggestJournalFolder(await readNotesFolder());
    folderState = data.copyFolder
      ? await inspectJournalFolder(data.copyFolder, { create: false })
      : { ok: true, isAvailable: false, isObsidian: false, vaultName: '', realFolder: '', message: '' };
  }

  async function save() {
    await settings.write({ format: FORMAT, ...data });
    store.touch();
  }

  async function activeRealFolder() {
    if (!data.copyToFiles || !data.copyFolder) return '';
    const checked = await inspectJournalFolder(data.copyFolder, { create: false });
    folderState = checked;
    if (!checked.ok) throw invalid(checked.message);
    return checked.isAvailable ? checked.realFolder : '';
  }

  async function copyEntryAttachmentsToFolder(realFolder, entry) {
    if (!realFolder) return;
    for (const pic of entry.pictures) {
      if (!pic.fileName) continue;
      const bytes = await media.read(pic.storedName);
      if (bytes) await copyAttachmentToFolder(realFolder, pic.fileName, bytes);
    }
    for (const clip of entry.audio) {
      if (!clip.fileName) continue;
      const bytes = await media.read(clip.storedName);
      if (bytes) await copyAttachmentToFolder(realFolder, clip.fileName, bytes);
    }
  }

  async function syncDaysToDisk(days, { copyAllAttachments = false } = {}) {
    const realFolder = await activeRealFolder();
    if (!realFolder) return;
    const nextFileHashes = { ...data.fileHashes };
    for (const day of new Set(days)) {
      const dayEntries = data.entries.filter((e) => e.day === day);
      if (copyAllAttachments) {
        for (const entry of dayEntries) await copyEntryAttachmentsToFolder(realFolder, entry);
      }
      const res = await syncDayFile(realFolder, day, dayEntries, nextFileHashes[day] || {});
      if (Object.keys(res.hashes).length) nextFileHashes[day] = res.hashes;
      else delete nextFileHashes[day];
    }
    data = { ...data, fileHashes: nextFileHashes };
  }

  async function captureAndDeletePicture(pic, realFolder) {
    const saved = {};
    const full = await media.read(pic.storedName);
    if (full) saved[pic.storedName] = full;
    if (pic.thumbName && pic.thumbName !== pic.storedName) {
      const thumb = await media.read(pic.thumbName);
      if (thumb) saved[pic.thumbName] = thumb;
    }
    await media.remove(pic.storedName);
    if (pic.thumbName && pic.thumbName !== pic.storedName) await media.remove(pic.thumbName);
    if (realFolder && pic.fileName) await removeAttachmentFromFolder(realFolder, pic.fileName);
    return saved;
  }

  async function captureAndDeleteAudio(clip, realFolder) {
    const saved = {};
    const bytes = await media.read(clip.storedName);
    if (bytes) saved[clip.storedName] = bytes;
    await media.remove(clip.storedName);
    if (realFolder && clip.fileName) await removeAttachmentFromFolder(realFolder, clip.fileName);
    return saved;
  }

  async function restoreMedia(savedMedia) {
    for (const [name, bytes] of Object.entries(savedMedia || {})) {
      await media.write(name, bytes);
    }
  }

  async function dropStaged(id) {
    const one = staged.get(id);
    if (!one) return;
    staged.delete(id);
    await media.remove(one.item.storedName);
    if (one.item.thumbName && one.item.thumbName !== one.item.storedName) {
      await media.remove(one.item.thumbName);
    }
  }

  async function trimStaged() {
    while (staged.size > MAX_STAGED) {
      const oldest = staged.keys().next().value;
      if (!oldest) break;
      await dropStaged(oldest);
    }
  }

  function validateLinksInput(rawLinks) {
    if (!Array.isArray(rawLinks)) return [];
    if (rawLinks.length > MAX_LINKS_PER_ENTRY) throw invalid(`Up to ${MAX_LINKS_PER_ENTRY} links per entry are supported.`);
    const seen = new Set();
    const out = [];
    for (const one of rawLinks) {
      if (!isRecord(one) || typeof one.url !== 'string') throw invalid('Each link needs a web address.');
      const parsed = validateLinkUrl(one.url);
      if (seen.has(parsed.href)) continue;
      seen.add(parsed.href);
      const title = cleanLine(one.title || parsed.hostname.replace(/^www\./i, ''), 200) || parsed.hostname.replace(/^www\./i, '');
      out.push({ id: `jl-${crypto.randomBytes(6).toString('hex')}`, url: parsed.href, title });
    }
    return out;
  }

  function findAttachmentRecord(attId) {
    const fromStage = staged.get(attId);
    if (fromStage) return { kind: fromStage.kind, item: fromStage.item };
    for (const entry of data.entries) {
      const pic = entry.pictures.find((p) => p.id === attId);
      if (pic) return { kind: 'picture', item: pic };
      const clip = entry.audio.find((a) => a.id === attId);
      if (clip) return { kind: 'audio', item: clip };
    }
    return null;
  }

  function personView() {
    const day = todayString(now());
    return {
      enabled: data.enabled,
      inviteDeclined: data.inviteDeclined,
      window: data.window,
      showPrompt: data.showPrompt,
      shareWithAgent: data.shareWithAgent,
      copyToFiles: data.copyToFiles,
      copyFolder: data.copyFolder,
      suggestedFolder,
      folderAvailable: folderState.isAvailable,
      folderIsObsidian: folderState.isObsidian,
      folderVaultName: folderState.vaultName,
      canRevealFolder: canReveal,
      todayPrompt: data.showPrompt ? promptForDay(day) : '',
      entries: [...data.entries].sort((a, b) => b.day.localeCompare(a.day) || b.at - a.at).map(publicEntry),
    };
  }

  return {
    routes: [
      {
        method: 'GET',
        path: '/api/journal/list',
        door: 'caller',
        async handle({ door }) {
          if (door.name === 'person') {
            await refreshFolderInfo();
            return { body: { ok: true, ...personView() } };
          }
          if (!data.enabled || !data.shareWithAgent) {
            throw forbidden('The journal is private.');
          }
          // Even when shared with the agent: text, links and transcripts ONLY — NEVER pictures or audio!
          return {
            body: {
              ok: true,
              shared: true,
              entries: [...data.entries]
                .sort((a, b) => b.day.localeCompare(a.day) || b.at - a.at)
                .map(({ id, day, time, prompt, text, links, audio }) => {
                  const transcripts = audio.map((a) => a.transcript).filter(Boolean);
                  return {
                    id,
                    day,
                    time,
                    ...(prompt ? { prompt } : {}),
                    text,
                    ...(links.length ? { links: links.map(({ url, title }) => ({ url, title })) } : {}),
                    ...(transcripts.length ? { transcripts } : {}),
                  };
                }),
            },
          };
        },
      },
      {
        method: 'POST',
        path: '/api/journal/settings',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body)) throw invalid('Expected a JSON object.');
          await refreshFolderInfo();
          const next = { ...data };
          let shouldSyncAll = false;

          if (body.enabled !== undefined) {
            if (typeof body.enabled !== 'boolean') throw invalid('enabled must be true or false.');
            next.enabled = body.enabled;
          }
          if (body.inviteDeclined !== undefined) {
            if (typeof body.inviteDeclined !== 'boolean') throw invalid('inviteDeclined must be true or false.');
            next.inviteDeclined = body.inviteDeclined;
          }
          if (body.window !== undefined) {
            if (!WINDOWS.includes(body.window)) throw invalid('window must be morning, afternoon, evening or all.');
            next.window = body.window;
          }
          if (body.showPrompt !== undefined) {
            if (typeof body.showPrompt !== 'boolean') throw invalid('showPrompt must be true or false.');
            next.showPrompt = body.showPrompt;
          }
          if (body.shareWithAgent !== undefined) {
            if (typeof body.shareWithAgent !== 'boolean') throw invalid('shareWithAgent must be true or false.');
            next.shareWithAgent = body.shareWithAgent;
          }
          if (body.copyToFiles !== undefined) {
            if (typeof body.copyToFiles !== 'boolean') throw invalid('copyToFiles must be true or false.');
            next.copyToFiles = body.copyToFiles;
          }
          if (body.copyFolder !== undefined) {
            const parsed = normalizeJournalFolder(body.copyFolder);
            if (!parsed.ok) throw invalid(parsed.message);
            next.copyFolder = parsed.folder;
          }

          // Only create the folder when the person explicitly says yes (copyToFiles === true).
          if (next.copyToFiles) {
            const targetFolder = next.copyFolder || suggestedFolder;
            const checked = await inspectJournalFolder(targetFolder, { create: true });
            if (!checked.ok) throw invalid(checked.message);
            next.copyFolder = checked.realFolder;
            folderState = checked;
            if (!data.copyToFiles || data.copyFolder !== next.copyFolder) {
              shouldSyncAll = true;
            }
          } else if (body.copyFolder !== undefined && next.copyFolder) {
            const checked = await inspectJournalFolder(next.copyFolder, { create: false });
            if (!checked.ok) throw invalid(checked.message);
            folderState = checked;
          }

          data = next;
          if (shouldSyncAll) {
            const allDays = [...new Set(data.entries.map((e) => e.day))];
            if (allDays.length) await syncDaysToDisk(allDays, { copyAllAttachments: true });
          }
          await save();
          return { body: { ok: true, ...personView() } };
        },
      },
      {
        method: 'POST',
        path: '/api/journal/open-folder',
        door: 'person',
        async handle() {
          if (!canReveal) throw conflict('Opening folders isn’t supported on this server.');
          if (!data.copyToFiles || !data.copyFolder) throw conflict('Choose a journal folder first.');
          const checked = await inspectJournalFolder(data.copyFolder, { create: false });
          folderState = checked;
          if (!checked.ok) throw invalid(checked.message);
          if (!checked.isAvailable) throw conflict('That journal folder isn’t available right now.');
          await doReveal(checked.realFolder);
          return { body: { ok: true, folder: checked.realFolder } };
        },
      },
      {
        method: 'POST',
        path: '/api/journal/upload',
        door: 'person',
        maxBodyBytes: UPLOAD_BODY_BYTES,
        async handle({ body }) {
          if (!isRecord(body)) throw invalid('Expected a JSON object.');
          const kind = body.kind === 'audio' ? 'audio' : body.kind === 'picture' ? 'picture' : '';
          if (!kind) throw invalid('Specify picture or audio.');
          const rawBytes = decodeBase64(body.data);
          const entryIndex = typeof body.entryId === 'string' && body.entryId ? data.entries.findIndex((e) => e.id === body.entryId) : -1;
          if (body.entryId && entryIndex < 0) throw notFound('That journal entry is no longer there.');
          const day = entryIndex >= 0 ? data.entries[entryIndex].day : (isDay(body.day) ? body.day : todayString(now()));

          if (kind === 'picture') {
            if (entryIndex >= 0 && data.entries[entryIndex].pictures.length >= MAX_PICTURES_PER_ENTRY) {
              throw invalid(`You can add up to ${MAX_PICTURES_PER_ENTRY} pictures per entry.`);
            }
            const processed = await processPicture(rawBytes, { ...(options.copyPicture ? { copy: options.copyPicture } : {}) });
            const id = `jp-${crypto.randomBytes(6).toString('hex')}`;
            const storedName = `${id}.${processed.ext}`;
            const hasDistinctThumb = processed.thumbBytes !== processed.bytes || processed.thumbExt !== processed.ext;
            const thumbName = hasDistinctThumb ? `${id}-thumb.${processed.thumbExt}` : storedName;
            const name = cleanLine(body.name || `photo.${processed.ext}`, 120) || `photo.${processed.ext}`;
            const fileName = safeAttachmentFileName(day, name, processed.ext, id);
            await media.write(storedName, processed.bytes);
            if (hasDistinctThumb) await media.write(thumbName, processed.thumbBytes);
            const pic = {
              id,
              name,
              mimeType: processed.mimeType,
              ext: processed.ext,
              bytes: processed.bytes.length,
              width: processed.width,
              height: processed.height,
              storedName,
              thumbName,
              thumbMimeType: processed.thumbMimeType,
              fileName,
            };
            const thumbDataUrl = `data:${processed.thumbMimeType};base64,${processed.thumbBytes.toString('base64')}`;

            if (entryIndex >= 0) {
              const updated = { ...data.entries[entryIndex], pictures: [...data.entries[entryIndex].pictures, pic] };
              const entries = [...data.entries];
              entries[entryIndex] = updated;
              data = { ...data, entries };
              const realFolder = await activeRealFolder();
              if (realFolder) await copyAttachmentToFolder(realFolder, pic.fileName, processed.bytes);
              await syncDaysToDisk([updated.day]);
              await save();
              return { body: { ok: true, attachment: publicPicture(pic), thumbDataUrl, entry: publicEntry(updated), ...personView() } };
            }

            staged.set(id, { kind: 'picture', item: pic, at: now() });
            await trimStaged();
            return { body: { ok: true, attachment: publicPicture(pic), thumbDataUrl } };
          }

          // Audio
          if (entryIndex >= 0 && data.entries[entryIndex].audio.length >= MAX_AUDIO_PER_ENTRY) {
            throw invalid(`You can add up to ${MAX_AUDIO_PER_ENTRY} voice notes per entry.`);
          }
          const audioInfo = inspectAudio(rawBytes, { durationSec: Number(body.durationSec) || 0 });
          const id = `ja-${crypto.randomBytes(6).toString('hex')}`;
          const storedName = `${id}.${audioInfo.ext}`;
          const name = cleanLine(body.name || `voice-note.${audioInfo.ext}`, 120) || `voice-note.${audioInfo.ext}`;
          const fileName = safeAttachmentFileName(day, name, audioInfo.ext, id);
          await media.write(storedName, rawBytes);
          const clip = {
            id,
            name,
            mimeType: audioInfo.mimeType,
            ext: audioInfo.ext,
            bytes: rawBytes.length,
            durationSec: audioInfo.durationSec,
            transcript: cleanText(body.transcript || '', MAX_TRANSCRIPT_CHARS),
            storedName,
            fileName,
          };

          if (entryIndex >= 0) {
            const updated = { ...data.entries[entryIndex], audio: [...data.entries[entryIndex].audio, clip] };
            const entries = [...data.entries];
            entries[entryIndex] = updated;
            data = { ...data, entries };
            const realFolder = await activeRealFolder();
            if (realFolder) await copyAttachmentToFolder(realFolder, clip.fileName, rawBytes);
            await syncDaysToDisk([updated.day]);
            await save();
            return { body: { ok: true, attachment: publicAudio(clip), entry: publicEntry(updated), ...personView() } };
          }

          staged.set(id, { kind: 'audio', item: clip, at: now() });
          await trimStaged();
          return { body: { ok: true, attachment: publicAudio(clip) } };
        },
      },
      {
        method: 'POST',
        path: '/api/journal/stage/remove',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.id !== 'string') throw invalid('Name the attachment to remove.');
          await dropStaged(body.id);
          return { body: { ok: true } };
        },
      },
      {
        method: 'GET',
        path: '/api/journal/media',
        door: 'person',
        async handle({ query }) {
          const id = query.get('id') || '';
          const size = query.get('size') === 'thumb' ? 'thumb' : 'full';
          const found = findAttachmentRecord(id);
          if (!found) throw notFound('That attachment is no longer here.');
          const fileName = found.kind === 'picture' && size === 'thumb' ? (found.item.thumbName || found.item.storedName) : found.item.storedName;
          const mimeType = found.kind === 'picture' && size === 'thumb' ? (found.item.thumbMimeType || found.item.mimeType) : found.item.mimeType;
          const bytes = await media.read(fileName);
          if (!bytes) throw notFound('That attachment file is missing.');
          return {
            body: {
              ok: true,
              id,
              mimeType,
              dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}`,
            },
          };
        },
      },
      {
        method: 'POST',
        path: '/api/journal/link-preview',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.url !== 'string' || !body.url.trim()) {
            throw invalid('Enter a web address.');
          }
          const link = await fetchLinkTitle(body.url, fetchFn);
          return { body: { ok: true, link } };
        },
      },
      {
        method: 'POST',
        path: '/api/journal/transcript',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.attachmentId !== 'string') throw invalid('Name the voice note.');
          const transcript = cleanText(body.transcript || '', MAX_TRANSCRIPT_CHARS);
          if (!transcript) throw invalid('No transcript text was found.');

          if (staged.has(body.attachmentId)) {
            const one = staged.get(body.attachmentId);
            if (one.kind !== 'audio') throw invalid('Only voice notes can be transcribed.');
            one.item = { ...one.item, transcript };
            return { body: { ok: true, attachment: publicAudio(one.item) } };
          }

          if (typeof body.entryId !== 'string') throw invalid('Name the journal entry.');
          const index = data.entries.findIndex((e) => e.id === body.entryId);
          if (index < 0) throw notFound('That journal entry is no longer there.');
          const entry = data.entries[index];
          const clipIdx = entry.audio.findIndex((a) => a.id === body.attachmentId);
          if (clipIdx < 0) throw notFound('That voice note is no longer there.');
          const audio = [...entry.audio];
          audio[clipIdx] = { ...audio[clipIdx], transcript };
          const updated = { ...entry, audio };
          const entries = [...data.entries];
          entries[index] = updated;
          data = { ...data, entries };
          await syncDaysToDisk([updated.day]);
          await save();
          return { body: { ok: true, entry: publicEntry(updated), ...personView() } };
        },
      },
      {
        method: 'POST',
        path: '/api/journal/add',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body)) throw invalid('Expected a JSON object.');
          const text = cleanText(body.text);
          const pictureIds = Array.isArray(body.pictureIds) ? body.pictureIds.filter((id) => typeof id === 'string') : [];
          const audioIds = Array.isArray(body.audioIds) ? body.audioIds.filter((id) => typeof id === 'string') : [];
          const transcripts = isRecord(body.audioTranscripts) ? body.audioTranscripts : {};
          const links = validateLinksInput(body.links);

          if (pictureIds.length > MAX_PICTURES_PER_ENTRY) {
            throw invalid(`You can add up to ${MAX_PICTURES_PER_ENTRY} pictures per entry.`);
          }
          if (audioIds.length > MAX_AUDIO_PER_ENTRY) {
            throw invalid(`You can add up to ${MAX_AUDIO_PER_ENTRY} voice notes per entry.`);
          }

          const at = now();
          const day = isDay(body.day) ? body.day : todayString(at);
          const time = isTime(body.time) ? body.time : timeString(at);
          const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 200) : (data.showPrompt ? promptForDay(day) : '');

          const pictures = [];
          for (const id of new Set(pictureIds)) {
            const found = staged.get(id);
            if (!found || found.kind !== 'picture') throw invalid('One of the pictures is no longer ready. Add it again.');
            pictures.push({ ...found.item, fileName: safeAttachmentFileName(day, found.item.name, found.item.ext, found.item.id) });
          }

          const audio = [];
          for (const id of new Set(audioIds)) {
            const found = staged.get(id);
            if (!found || found.kind !== 'audio') throw invalid('One of the voice notes is no longer ready. Add it again.');
            const extraTranscript = typeof transcripts[id] === 'string' ? cleanText(transcripts[id], MAX_TRANSCRIPT_CHARS) : '';
            audio.push({
              ...found.item,
              transcript: extraTranscript || found.item.transcript || '',
              fileName: safeAttachmentFileName(day, found.item.name, found.item.ext, found.item.id),
            });
          }

          if (!text && !pictures.length && !audio.length && !links.length) {
            throw invalid('Write something or add a picture, voice note or link first.');
          }

          // Remove attached items from staging map (files stay in journal-media/).
          for (const p of pictures) staged.delete(p.id);
          for (const a of audio) staged.delete(a.id);

          const entry = { id: `jrn-${crypto.randomBytes(6).toString('hex')}`, day, at, time, prompt, text, pictures, audio, links };
          data = { ...data, entries: [...data.entries, entry] };
          const realFolder = await activeRealFolder();
          if (realFolder) await copyEntryAttachmentsToFolder(realFolder, entry);
          await syncDaysToDisk([day]);
          await save();
          return { body: { ok: true, entry: publicEntry(entry), ...personView() } };
        },
      },
      {
        method: 'POST',
        path: '/api/journal/edit',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.id !== 'string') throw invalid('Name the entry to edit.');
          const index = data.entries.findIndex((one) => one.id === body.id);
          if (index < 0) throw notFound('That journal entry is no longer there.');
          const current = data.entries[index];
          const text = cleanText(body.text);
          if (!text && !current.pictures.length && !current.audio.length && !current.links.length) {
            throw invalid('An entry cannot be empty.');
          }
          const updated = { ...current, text };
          const entries = [...data.entries];
          entries[index] = updated;
          data = { ...data, entries };
          await syncDaysToDisk([updated.day]);
          await save();
          return { body: { ok: true, entry: publicEntry(updated), ...personView() } };
        },
      },
      {
        method: 'POST',
        path: '/api/journal/attachment/delete',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.entryId !== 'string' || typeof body.attachmentId !== 'string') {
            throw invalid('Name the entry and attachment to remove.');
          }
          const kind = ['picture', 'audio', 'link'].includes(body.kind) ? body.kind : '';
          if (!kind) throw invalid('Specify picture, audio or link.');
          const index = data.entries.findIndex((e) => e.id === body.entryId);
          if (index < 0) throw notFound('That journal entry is no longer there.');
          const entry = data.entries[index];
          const listKey = kind === 'picture' ? 'pictures' : kind === 'audio' ? 'audio' : 'links';
          const target = entry[listKey].find((one) => one.id === body.attachmentId);
          if (!target) throw notFound('That attachment is no longer there.');

          const nextEntry = { ...entry, [listKey]: entry[listKey].filter((one) => one.id !== body.attachmentId) };
          if (!hasEntryContent(nextEntry)) {
            throw invalid('Add text or delete the whole entry instead.');
          }

          const realFolder = await activeRealFolder();
          let savedMedia = {};
          if (kind === 'picture') savedMedia = await captureAndDeletePicture(target, realFolder);
          else if (kind === 'audio') savedMedia = await captureAndDeleteAudio(target, realFolder);

          const undoId = `jundo-${crypto.randomBytes(6).toString('hex')}`;
          undoStack.push({ id: undoId, type: 'attachment', entryId: entry.id, kind, attachment: target, savedMedia });
          if (undoStack.length > MAX_UNDO) undoStack.shift();

          const entries = [...data.entries];
          entries[index] = nextEntry;
          data = { ...data, entries };
          await syncDaysToDisk([entry.day]);
          await save();
          return { body: { ok: true, undo: undoId, entry: publicEntry(nextEntry), ...personView() } };
        },
      },
      {
        method: 'POST',
        path: '/api/journal/delete',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.id !== 'string') throw invalid('Name the entry to delete.');
          const entry = data.entries.find((one) => one.id === body.id);
          if (!entry) throw notFound('That journal entry is no longer there.');

          const realFolder = await activeRealFolder();
          const savedMedia = {};
          for (const pic of entry.pictures) {
            Object.assign(savedMedia, await captureAndDeletePicture(pic, realFolder));
          }
          for (const clip of entry.audio) {
            Object.assign(savedMedia, await captureAndDeleteAudio(clip, realFolder));
          }

          const undoId = `jundo-${crypto.randomBytes(6).toString('hex')}`;
          undoStack.push({ id: undoId, type: 'entry', entry, savedMedia });
          if (undoStack.length > MAX_UNDO) undoStack.shift();
          data = { ...data, entries: data.entries.filter((one) => one.id !== body.id) };
          await syncDaysToDisk([entry.day]);
          await save();
          return { body: { ok: true, undo: undoId, ...personView() } };
        },
      },
      {
        method: 'POST',
        path: '/api/journal/undo',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.id !== 'string') throw invalid('Name the undo id.');
          const index = undoStack.findIndex((one) => one.id === body.id);
          if (index < 0) throw notFound('Nothing to undo.');
          const [item] = undoStack.splice(index, 1);

          if (item.type === 'attachment') {
            const entryIdx = data.entries.findIndex((e) => e.id === item.entryId);
            if (entryIdx < 0) throw notFound('That journal entry is no longer there.');
            await restoreMedia(item.savedMedia);
            const entry = data.entries[entryIdx];
            const listKey = item.kind === 'picture' ? 'pictures' : item.kind === 'audio' ? 'audio' : 'links';
            if (!entry[listKey].some((one) => one.id === item.attachment.id)) {
              const updated = { ...entry, [listKey]: [...entry[listKey], item.attachment] };
              const entries = [...data.entries];
              entries[entryIdx] = updated;
              data = { ...data, entries };
              const realFolder = await activeRealFolder();
              if (realFolder && (item.kind === 'picture' || item.kind === 'audio')) {
                const bytes = item.savedMedia[item.attachment.storedName];
                if (bytes && item.attachment.fileName) await copyAttachmentToFolder(realFolder, item.attachment.fileName, bytes);
              }
              await syncDaysToDisk([updated.day]);
              await save();
              return { body: { ok: true, entry: publicEntry(updated), ...personView() } };
            }
            return { body: { ok: true, entry: publicEntry(entry), ...personView() } };
          }

          const { entry, savedMedia } = item;
          await restoreMedia(savedMedia);
          if (!data.entries.some((one) => one.id === entry.id)) {
            data = { ...data, entries: [...data.entries, entry] };
            const realFolder = await activeRealFolder();
            if (realFolder) await copyEntryAttachmentsToFolder(realFolder, entry);
            await syncDaysToDisk([entry.day]);
            await save();
          }
          return { body: { ok: true, entry: publicEntry(entry), ...personView() } };
        },
      },
      {
        method: 'GET',
        path: '/api/journal/export',
        door: 'person',
        async handle() {
          const markdown = exportJournalMarkdown(data.entries);
          return {
            status: 200,
            headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'attachment; filename="journal.md"' },
            body: markdown,
          };
        },
      },
    ],
    // Strictly person-only in snapshot: never sent to agents, AI or phone.
    status(door) {
      if (door?.name !== 'person') return undefined;
      return personView();
    },
    // No notices, no reminders, no streaks.
    needs() {
      return [];
    },
    async stop() {
      for (const id of [...staged.keys()]) await dropStaged(id);
    },
  };
}
