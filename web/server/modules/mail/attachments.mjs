/**
 * Draft attachments on disk, and safe file lookup in folders the person chose for their agent.
 * Files stay in `attachments/` inside the data folder until the sent copy is in the mailbox or the draft is gone.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CounterphaseError } from '../../errors.mjs';
import { safeName } from './reading.mjs';
import { directionTo } from '../../../src/places/settings/table.js';

export const ATTACHMENTS_DIR = 'attachments';
export const MAX_ATTACHMENTS_BYTES = 25 * 1024 * 1024;
export const MAX_ATTACHMENTS_COUNT = 25;
const ATT_ID_RE = /^att-[0-9a-f]{24}$/;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const tooLarge = () => new CounterphaseError('Attachments can be 25 MB in total at most.', 'payload_too_large');

const MIME_TYPES = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.ics': 'text/calendar',
  '.eml': 'message/rfc822',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function mimeTypeOf(name, given = '') {
  const clean = typeof given === 'string' && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(given.trim()) ? given.trim().toLowerCase() : '';
  if (clean && clean !== 'application/octet-stream') return clean;
  return MIME_TYPES[path.extname(String(name || '')).toLowerCase()] || 'application/octet-stream';
}

export function isAttachmentId(id) {
  return typeof id === 'string' && ATT_ID_RE.test(id);
}

/** @param {string} dataDir */
export function openAttachmentStore(dataDir) {
  const dir = path.join(dataDir, ATTACHMENTS_DIR);
  const fileOf = (id) => {
    if (!isAttachmentId(id)) throw invalid('That attachment is not valid.');
    return path.join(dir, id);
  };

  return {
    dir,
    /** @param {Buffer} bytes */
    async save(bytes) {
      if (!Buffer.isBuffer(bytes)) throw invalid('That file could not be read.');
      if (bytes.length > MAX_ATTACHMENTS_BYTES) throw tooLarge();
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const id = `att-${crypto.randomBytes(12).toString('hex')}`;
      await fs.writeFile(path.join(dir, id), bytes, { mode: 0o600 });
      return { id, bytes: bytes.length };
    },
    async read(id) {
      try {
        return await fs.readFile(fileOf(id));
      } catch (err) {
        if (err?.code === 'ENOENT') throw new CounterphaseError('An attached file is missing from this computer. Attach it again before sending.', 'not_found');
        throw err;
      }
    },
    async remove(id) {
      if (!isAttachmentId(id)) return;
      await fs.rm(path.join(dir, id), { force: true }).catch(() => {});
    },
    /** Removes files no draft references any more. @param {Set<string>} keep */
    async prune(keep) {
      const names = await fs.readdir(dir).catch(() => []);
      await Promise.all(names.filter((name) => ATT_ID_RE.test(name) && !keep.has(name)).map((name) => fs.rm(path.join(dir, name), { force: true }).catch(() => {})));
    },
    async size() {
      const names = await fs.readdir(dir).catch(() => []);
      const sizes = await Promise.all(names.filter((name) => ATT_ID_RE.test(name)).map((name) => fs.stat(path.join(dir, name)).then(({ size }) => size, () => 0)));
      return sizes.reduce((sum, n) => sum + n, 0);
    },
  };
}

// ---- Agent folder security ----------------------------------------------------------------------

const KEY_EXTS = new Set([
  '.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.kdbx', '.ppk', '.gpg', '.asc', '.age',
  '.env', '.secret', '.token', '.credentials', '.keychain', '.keychain-db',
]);
const KEY_NAMES = /^(?:id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|authorized_keys|known_hosts|credentials(?:\.json)?|secrets?(?:\.json)?|auth\.json|\.env(?:\..+)?|.*(?:private|secret)[._-]?key.*)$/i;

export function isHiddenPath(relativePath) {
  return relativePath.split(path.sep).some((part) => part.startsWith('.'));
}

export function isKeyFile(name) {
  const base = path.basename(name);
  const ext = path.extname(base).toLowerCase();
  return KEY_EXTS.has(ext) || KEY_NAMES.test(base);
}

/** Expands `~` and resolves a folder chosen by the person in Settings. */
export async function checkAttachFolder(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) throw invalid('Enter a folder path.');
  const expanded = trimmed === '~' ? os.homedir() : trimmed.startsWith('~/') ? path.join(os.homedir(), trimmed.slice(2)) : trimmed;
  if (!path.isAbsolute(expanded)) throw invalid('Give the whole path of the folder, such as ~/Documents/Share.');
  let real;
  try {
    real = await fs.realpath(expanded);
    const stat = await fs.stat(real);
    if (!stat.isDirectory()) throw invalid('Choose a folder, not a file.');
  } catch (err) {
    if (err instanceof CounterphaseError) throw err;
    throw invalid('That folder could not be found.');
  }
  return real;
}

const MAX_WALK_DEPTH = 5;
const MAX_WALK_ENTRIES = 5000;

async function insideRoot(root, candidate) {
  const realRoot = await fs.realpath(root);
  const realFile = await fs.realpath(candidate);
  if (realFile === realRoot || !realFile.startsWith(realRoot + path.sep)) return null;
  const rel = path.relative(realRoot, realFile);
  if (!rel || rel.startsWith('..') || isHiddenPath(rel)) return null;
  // Also check the lexical path inside the root for hidden segments.
  const lexicalRel = path.relative(realRoot, path.resolve(candidate));
  if (lexicalRel && !lexicalRel.startsWith('..') && isHiddenPath(lexicalRel)) return null;
  return { realRoot, realFile, rel };
}

async function readSafeFile(realFile) {
  const base = path.basename(realFile);
  if (base.startsWith('.') || isKeyFile(base)) {
    throw new CounterphaseError('Hidden files and keys cannot be attached by an agent.', 'not_allowed');
  }
  const stat = await fs.stat(realFile);
  if (!stat.isFile()) throw invalid('Choose a regular file.');
  if (stat.size > MAX_ATTACHMENTS_BYTES) throw tooLarge();
  return { path: realFile, name: safeName(base), type: mimeTypeOf(base), bytes: await fs.readFile(realFile) };
}

/**
 * Resolves a file for an agent inside the folders chosen by the person in Settings.
 * Refuses hidden files, keys, and any symlink or path leading outside those folders.
 * @param {string[]} folders
 * @param {{ file?: string, name?: string }} query
 */
export async function resolveAgentFile(folders, { file, name }) {
  const roots = Array.isArray(folders) ? folders.filter((f) => typeof f === 'string' && f.trim()) : [];
  if (!roots.length) {
    throw new CounterphaseError(`No folders are open for your agent to attach files from. Choose one in ${directionTo('mail.attachFolders')}.`, 'not_allowed');
  }

  // Direct file path (e.g. from an outside agent): must lie strictly inside one of the chosen folders.
  if (file) {
    const trimmed = String(file).trim();
    const expanded = trimmed === '~' ? os.homedir() : trimmed.startsWith('~/') ? path.join(os.homedir(), trimmed.slice(2)) : trimmed;
    if (!path.isAbsolute(expanded)) throw new CounterphaseError('Give the whole path of the file.', 'invalid_request');
    const base = path.basename(expanded);
    if (base.startsWith('.') || isKeyFile(base)) {
      throw new CounterphaseError('Hidden files and keys cannot be attached by an agent.', 'not_allowed');
    }
    let verified = null;
    for (const root of roots) {
      try {
        const hit = await insideRoot(root, expanded);
        if (hit) { verified = hit; break; }
      } catch {
        // Folder or target missing; try next root.
      }
    }
    if (!verified) {
      throw new CounterphaseError('That file is not inside a folder you allowed for your agent.', 'not_allowed');
    }
    return readSafeFile(verified.realFile);
  }

  // Search by name inside the chosen folders.
  const wanted = String(name || '').trim();
  if (!wanted) throw invalid('Name the file to attach.');
  if (wanted.startsWith('.') || isKeyFile(wanted)) {
    throw new CounterphaseError('Hidden files and keys cannot be attached by an agent.', 'not_allowed');
  }

  const lower = wanted.toLowerCase();
  const norm = (value) => value.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  const normWanted = norm(wanted);
  const exact = [];
  const partial = [];
  let seen = 0;

  async function walk(realRoot, currentDir, depth) {
    if (depth > MAX_WALK_DEPTH || seen >= MAX_WALK_ENTRIES) return;
    const entries = await fs.readdir(currentDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (seen >= MAX_WALK_ENTRIES) return;
      seen += 1;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(currentDir, entry.name);
      let real;
      try {
        real = await fs.realpath(full);
      } catch {
        continue;
      }
      if (!real.startsWith(realRoot + path.sep)) continue;
      const rel = path.relative(realRoot, real);
      if (isHiddenPath(rel)) continue;
      const stat = await fs.stat(real).catch(() => null);
      if (!stat) continue;
      if (stat.isDirectory()) {
        await walk(realRoot, real, depth + 1);
      } else if (stat.isFile()) {
        if (isKeyFile(entry.name)) continue;
        const entryLow = entry.name.toLowerCase();
        if (entryLow === lower) exact.push(real);
        else if (entryLow.includes(lower) || (normWanted && norm(entry.name).includes(normWanted))) partial.push(real);
      }
    }
  }

  for (const root of roots) {
    const realRoot = await fs.realpath(root).catch(() => null);
    if (realRoot) await walk(realRoot, realRoot, 0);
  }

  const matches = exact.length ? exact : partial;
  const unique = [...new Set(matches)];
  if (!unique.length) throw new CounterphaseError(`No file named “${wanted}” was found in your allowed folders.`, 'not_found');
  if (unique.length > 1) {
    const list = unique.slice(0, 5).map((p) => path.basename(p)).join(', ');
    throw new CounterphaseError(`More than one file matches “${wanted}”: ${list}. Name the exact file.`, 'conflict');
  }
  return readSafeFile(unique[0]);
}
