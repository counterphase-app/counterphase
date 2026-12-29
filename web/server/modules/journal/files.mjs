/**
 * Safe, non-destructive local file copies for the private Journal:
 * - One Markdown file per day (YYYY-MM-DD.md) plus a sibling `attachments/` folder.
 * - Only created after the person explicitly says yes; never silently.
 * - Re-saving updates Counterphase's blocks without destroying text the person added by hand.
 * - Refuses hidden folders, relative paths, traversal, and symlinks out of the folder.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CounterphaseError } from '../../errors.mjs';
import { normalizeFolderPath } from '../../folder-path.mjs';

export const ATTACHMENTS_SUBDIR = 'attachments';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ENTRY_BLOCK_RE = /<!-- counterphase:journal:entry:([a-z0-9-]+):start -->\n([\s\S]*?)\n<!-- counterphase:journal:entry:\1:end -->/g;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const hashText = (text) => crypto.createHash('sha256').update(String(text || '')).digest('hex').slice(0, 16);

/** Default suggestion: Journal inside the notes folder if set, else ~/Documents/Counterphase Journal. */
export function suggestJournalFolder(notesFolder = '') {
  const clean = typeof notesFolder === 'string' ? notesFolder.trim() : '';
  if (clean) return path.join(clean, 'Journal');
  return path.join(os.homedir(), 'Documents', 'Counterphase Journal');
}

/** True if any segment of a path is hidden (starts with '.'). */
export function hasHiddenSegment(filePath) {
  return String(filePath || '')
    .split(/[\\/]+/)
    .filter(Boolean)
    .some((part) => part.startsWith('.'));
}

/** Expands leading ~ and checks basic lexical safety (absolute, no null bytes, no traversal, no hidden segments). */
export function normalizeJournalFolder(raw) {
  if (typeof raw !== 'string') return { ok: false, message: 'Enter a folder path on this computer.' };
  const normalized = normalizeFolderPath(raw);
  if (!normalized) return { ok: true, folder: '' };
  if (normalized.includes('\0')) return { ok: false, message: 'That folder path is not valid.' };
  const rawParts = normalized.split(/[\\/]+/).filter(Boolean);
  if (rawParts.some((part) => part === '..' || part === '.' || part.startsWith('.'))) {
    return { ok: false, message: 'Hidden folders and relative paths can’t be used for journal files.' };
  }
  if (!path.isAbsolute(normalized)) return { ok: false, message: 'Use a full folder path on this computer.' };
  const resolved = path.resolve(normalized);
  if (hasHiddenSegment(resolved)) {
    return { ok: false, message: 'Hidden folders can’t be used for journal files.' };
  }
  return { ok: true, folder: resolved };
}

/** Checks that no component of `target` (below top-level OS symlinks like /tmp or /var on macOS) is a symlink. */
async function assertNoSymlinkInPath(target) {
  const segments = [];
  let cur = path.resolve(target);
  while (true) {
    segments.push(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  segments.reverse();
  for (const seg of segments) {
    // Allow top-level OS aliases like /tmp -> /private/tmp and /var -> /private/var on macOS.
    if (path.dirname(seg) === '/' && ['/tmp', '/var', '/etc'].includes(seg)) continue;
    try {
      const st = await fs.lstat(seg);
      if (st.isSymbolicLink()) {
        throw invalid('Symbolic links can’t be used for the journal folder.');
      }
    } catch (err) {
      if (err instanceof CounterphaseError) throw err;
      if (err?.code === 'ENOENT') break;
      throw invalid('Could not inspect the journal folder.');
    }
  }
}

/** Detects whether `realFolder` or its parent is an Obsidian vault. */
async function detectObsidian(realFolder) {
  for (const candidate of [realFolder, path.dirname(realFolder)]) {
    if (!candidate || candidate === path.dirname(candidate)) continue;
    try {
      const obs = await fs.stat(path.join(candidate, '.obsidian'));
      if (obs.isDirectory()) return { isObsidian: true, vaultName: path.basename(candidate) };
    } catch {
      // Not an Obsidian vault here.
    }
  }
  return { isObsidian: false, vaultName: '' };
}

/**
 * Validates (and optionally creates) the chosen journal files folder.
 * Refuses hidden folders, symlinks, and non-directories.
 */
export async function inspectJournalFolder(raw, { create = false } = {}) {
  const parsed = normalizeJournalFolder(raw || '');
  if (!parsed.ok) return { ok: false, isAvailable: false, isObsidian: false, vaultName: '', realFolder: '', message: parsed.message };
  if (!parsed.folder) return { ok: true, isAvailable: false, isObsidian: false, vaultName: '', realFolder: '', message: '' };
  try {
    await assertNoSymlinkInPath(parsed.folder);
    let stat = null;
    try {
      stat = await fs.lstat(parsed.folder);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw invalid('Could not inspect the journal folder.');
    }
    if (stat) {
      if (stat.isSymbolicLink()) throw invalid('Symbolic links can’t be used for the journal folder.');
      if (!stat.isDirectory()) throw invalid('Choose a folder, not a file.');
    } else if (create) {
      await fs.mkdir(parsed.folder, { recursive: true, mode: 0o700 });
    } else {
      return { ok: true, isAvailable: false, isObsidian: false, vaultName: '', realFolder: '', message: '' };
    }
    const realFolder = await fs.realpath(parsed.folder);
    if (hasHiddenSegment(realFolder)) throw invalid('Hidden folders can’t be used for journal files.');
    const obs = await detectObsidian(realFolder);
    return { ok: true, isAvailable: true, ...obs, realFolder, message: '' };
  } catch (err) {
    if (err instanceof CounterphaseError) {
      return { ok: false, isAvailable: false, isObsidian: false, vaultName: '', realFolder: '', message: err.message };
    }
    return { ok: false, isAvailable: false, isObsidian: false, vaultName: '', realFolder: '', message: 'Could not open that journal folder.' };
  }
}

/** Resolves a single filename safely inside `baseDir` (which must be inside `realRoot`). Refuses symlinks and hidden names. */
export async function safeJournalPath(realRoot, baseDir, fileName) {
  if (typeof fileName !== 'string' || !fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('\0') || fileName.startsWith('.') || fileName === '..') {
    return { ok: false, message: 'Unsafe file name.' };
  }
  const rootPrefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
  const target = path.resolve(baseDir, fileName);
  if (!target.startsWith(rootPrefix)) return { ok: false, message: 'File path escapes the journal folder.' };
  try {
    const lstat = await fs.lstat(target);
    if (lstat.isSymbolicLink()) {
      return { ok: false, message: 'Couldn’t follow a link inside the journal folder.' };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') return { ok: false, message: 'Could not inspect the target file.' };
  }
  return { ok: true, target };
}

/** Formats the inner Markdown of one journal entry (shared by day files and export). */
export function renderEntryMarkdown(entry, { includeAttachmentPaths = true } = {}) {
  const parts = [`## ${entry.time}`];
  if (entry.prompt) parts.push(`*${entry.prompt}*`);
  if (entry.text) parts.push(entry.text);

  const pictures = Array.isArray(entry.pictures) ? entry.pictures : [];
  if (pictures.length) {
    const lines = pictures.map((pic) => {
      const alt = String(pic.name || 'Picture').replace(/[[\]\r\n]/g, '');
      return includeAttachmentPaths && pic.fileName
        ? `![${alt}](${ATTACHMENTS_SUBDIR}/${encodeURIComponent(pic.fileName).replace(/%2F/g, '/')})`
        : `[Picture: ${alt}]`;
    });
    parts.push(lines.join('\n\n'));
  }

  const audio = Array.isArray(entry.audio) ? entry.audio : [];
  if (audio.length) {
    const lines = audio.map((clip) => {
      const label = String(clip.name || 'Voice note').replace(/[[\]\r\n]/g, '');
      const link = includeAttachmentPaths && clip.fileName
        ? `[Voice note: ${label}](${ATTACHMENTS_SUBDIR}/${encodeURIComponent(clip.fileName).replace(/%2F/g, '/')})`
        : `[Voice note: ${label}]`;
      const transcript = clip.transcript ? `\n\n> ${String(clip.transcript).trim().replace(/\n/g, '\n> ')}` : '';
      return `${link}${transcript}`;
    });
    parts.push(lines.join('\n\n'));
  }

  const links = Array.isArray(entry.links) ? entry.links : [];
  if (links.length) {
    const lines = links.map((link) => {
      const title = String(link.title || link.url).replace(/[[\]\r\n]/g, '');
      return `- [${title}](${link.url})`;
    });
    parts.push(lines.join('\n'));
  }

  return parts.join('\n\n');
}

function entryBlock(id, inner) {
  return `<!-- counterphase:journal:entry:${id}:start -->\n${inner}\n<!-- counterphase:journal:entry:${id}:end -->`;
}

/**
 * Merges Counterphase's entries for a single day into an existing `YYYY-MM-DD.md` file
 * without destroying any text the person added by hand.
 */
export function mergeDayMarkdown(existing, day, entries, lastHashes = {}) {
  const ordered = [...entries].sort((a, b) => a.at - b.at);
  const currentIds = new Set(ordered.map((e) => e.id));
  const nextHashes = { ...lastHashes };

  if (existing === null) {
    if (!ordered.length) return { content: null, hashes: {}, shouldDelete: false };
    const blocks = ordered.map((entry) => {
      const inner = renderEntryMarkdown(entry, { includeAttachmentPaths: true });
      nextHashes[entry.id] = hashText(inner);
      return entryBlock(entry.id, inner);
    });
    return { content: `# ${day}\n\n${blocks.join('\n\n')}\n`, hashes: nextHashes, shouldDelete: false };
  }

  let out = String(existing).replace(/\r\n?/g, '\n');

  // 1. Update existing blocks or append new entries.
  for (const entry of ordered) {
    const startMarker = `<!-- counterphase:journal:entry:${entry.id}:start -->`;
    const endMarker = `<!-- counterphase:journal:entry:${entry.id}:end -->`;
    const nextInner = renderEntryMarkdown(entry, { includeAttachmentPaths: true });
    const nextHash = hashText(nextInner);
    const startIdx = out.indexOf(startMarker);
    const endIdx = out.indexOf(endMarker);

    if (startIdx >= 0 && endIdx > startIdx) {
      const currentInner = out.slice(startIdx + startMarker.length + 1, endIdx - 1);
      const currentHash = hashText(currentInner);
      const untouched = Boolean(lastHashes[entry.id]) && currentHash === lastHashes[entry.id];
      if (untouched) {
        out = out.slice(0, startIdx) + entryBlock(entry.id, nextInner) + out.slice(endIdx + endMarker.length);
        nextHashes[entry.id] = nextHash;
      } else if (entry.text && !currentInner.includes(entry.text)) {
        const combined = `${currentInner.trimEnd()}\n\n${entry.text}`;
        out = out.slice(0, startIdx) + entryBlock(entry.id, combined) + out.slice(endIdx + endMarker.length);
        nextHashes[entry.id] = hashText(combined);
      }
    } else {
      const prefix = out.trimEnd();
      out = prefix ? `${prefix}\n\n${entryBlock(entry.id, nextInner)}\n` : `# ${day}\n\n${entryBlock(entry.id, nextInner)}\n`;
      nextHashes[entry.id] = nextHash;
    }
  }

  // 2. Remove managed blocks for deleted entries ONLY if the person has not hand-edited inside them.
  out = out.replace(ENTRY_BLOCK_RE, (full, id, currentInner) => {
    if (currentIds.has(id)) return full;
    const untouched = Boolean(lastHashes[id]) && hashText(currentInner) === lastHashes[id];
    delete nextHashes[id];
    if (untouched) return '';
    // Keep hand-edited text intact.
    return full;
  });

  // Clean up extra blank lines left by removed blocks.
  out = out.replace(/\n{3,}/g, '\n\n').trimEnd();
  if (out) out += '\n';

  // Delete the day file only if no entries remain and no hand-added text exists.
  if (!ordered.length) {
    const trimmed = out.trim();
    if (!trimmed || trimmed === `# ${day}`) {
      return { content: null, hashes: {}, shouldDelete: true };
    }
  }

  return { content: out, hashes: nextHashes, shouldDelete: false };
}

/** Ensures the sibling attachments directory exists safely inside `realFolder`. */
async function ensureAttachmentsDir(realFolder) {
  const checked = await safeJournalPath(realFolder, realFolder, ATTACHMENTS_SUBDIR);
  if (!checked.ok) throw invalid(checked.message);
  try {
    const st = await fs.lstat(checked.target);
    if (st.isSymbolicLink() || !st.isDirectory()) throw invalid('The attachments folder inside your journal folder isn’t a regular folder.');
  } catch (err) {
    if (err instanceof CounterphaseError) throw err;
    if (err?.code === 'ENOENT') await fs.mkdir(checked.target, { mode: 0o700 });
    else throw invalid('Could not inspect the attachments folder.');
  }
  const realAtt = await fs.realpath(checked.target);
  const expected = path.join(realFolder, ATTACHMENTS_SUBDIR);
  if (realAtt !== expected) throw invalid('The attachments folder points outside your journal folder.');
  return realAtt;
}

/** Writes one day's Markdown file safely, preserving hand-added text. */
export async function syncDayFile(realFolder, day, entries, lastHashes = {}) {
  if (!DAY_RE.test(day)) throw invalid('Invalid journal day.');
  const fileName = `${day}.md`;
  const checked = await safeJournalPath(realFolder, realFolder, fileName);
  if (!checked.ok) throw invalid(checked.message);

  let existing = null;
  try {
    existing = await fs.readFile(checked.target, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw invalid('Could not read the existing journal day file.');
  }

  const merged = mergeDayMarkdown(existing, day, entries, lastHashes);
  if (merged.shouldDelete) {
    await fs.rm(checked.target, { force: true }).catch(() => {});
    return { hashes: {} };
  }
  if (merged.content !== null) {
    await fs.writeFile(checked.target, merged.content, 'utf8');
  }
  return { hashes: merged.hashes };
}

/** Copies a single attachment file into `<realFolder>/attachments/<fileName>` safely. */
export async function copyAttachmentToFolder(realFolder, fileName, bytes) {
  const attDir = await ensureAttachmentsDir(realFolder);
  const checked = await safeJournalPath(realFolder, attDir, fileName);
  if (!checked.ok) throw invalid(checked.message);
  await fs.writeFile(checked.target, bytes, { mode: 0o600 });
}

/** Removes a Counterphase-managed attachment copy from `<realFolder>/attachments/<fileName>`. Never touches anything else. */
export async function removeAttachmentFromFolder(realFolder, fileName) {
  if (!fileName) return;
  const attCheck = await safeJournalPath(realFolder, realFolder, ATTACHMENTS_SUBDIR);
  if (!attCheck.ok) return;
  const attDir = await fs.realpath(attCheck.target).catch(() => '');
  if (!attDir || attDir !== path.join(realFolder, ATTACHMENTS_SUBDIR)) return;
  const checked = await safeJournalPath(realFolder, attDir, fileName);
  if (!checked.ok) return;
  await fs.rm(checked.target, { force: true }).catch(() => {});
}

/** Whether this server can reveal a local folder in the OS file manager. */
export function canRevealLocalFolder() {
  return ['darwin', 'linux', 'win32'].includes(process.platform);
}

/** Reveals a validated local folder in Finder / File Explorer / file manager. */
export async function revealLocalFolder(realFolder) {
  const cmd = process.platform === 'darwin'
    ? ['/usr/bin/open', [realFolder]]
    : process.platform === 'win32'
      ? ['explorer', [realFolder]]
      : ['xdg-open', [realFolder]];
  await new Promise((resolve, reject) => {
    execFile(cmd[0], cmd[1], { timeout: 10_000 }, (err) => (err ? reject(err) : resolve(undefined)));
  });
}
