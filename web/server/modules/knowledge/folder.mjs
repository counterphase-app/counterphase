/** Safe local folder handling for saving items to a notes folder or Obsidian vault. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { isWsl } from '../../../live-reader.mjs';
import { normalizeFolderPath } from '../../folder-path.mjs';

/** Normalises pasted paths and rejects relative paths or null bytes. */
export function normalizeLocalFolder(raw, { hint = '' } = {}) {
  if (typeof raw !== 'string') return { ok: false, message: 'Enter a folder path on this computer.' };
  const normalized = normalizeFolderPath(raw);
  if (!normalized) return { ok: true, folder: '' };
  if (normalized.includes('\0')) return { ok: false, message: 'That folder path is not valid.' };
  if (!path.isAbsolute(normalized)) return { ok: false, message: hint ? `Use a full folder path on this computer, such as ${hint}.` : 'Use a full folder path on this computer.' };
  return { ok: true, folder: path.resolve(normalized) };
}

/** Checks whether the chosen folder currently exists, is a directory, and whether it is an Obsidian vault. */
export async function inspectFolder(folder) {
  if (!folder) return { isAvailable: false, isObsidian: false, vaultName: '', realFolder: '' };
  try {
    const stat = await fs.stat(folder);
    if (!stat.isDirectory()) return { isAvailable: false, isObsidian: false, vaultName: '', realFolder: '' };
    const realFolder = await fs.realpath(folder);
    let isObsidian = false;
    try {
      const obs = await fs.stat(path.join(realFolder, '.obsidian'));
      isObsidian = obs.isDirectory();
    } catch {
      isObsidian = false;
    }
    return { isAvailable: true, isObsidian, vaultName: isObsidian ? path.basename(realFolder) : '', realFolder };
  } catch {
    return { isAvailable: false, isObsidian: false, vaultName: '', realFolder: '' };
  }
}

/**
 * Resolves a single filename safely inside `realFolder`.
 * Rejects path separators, traversal, hidden files, and symlinks pointing outside the folder.
 */
export async function safeTargetPath(realFolder, fileName) {
  if (typeof fileName !== 'string' || !fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('\0') || fileName.startsWith('.')) {
    return { ok: false, message: 'Unsafe file name.' };
  }
  const target = path.resolve(realFolder, fileName);
  const prefix = realFolder.endsWith(path.sep) ? realFolder : `${realFolder}${path.sep}`;
  if (!target.startsWith(prefix)) return { ok: false, message: 'File path escapes the chosen folder.' };
  try {
    const lstat = await fs.lstat(target);
    if (lstat.isSymbolicLink()) {
      const realTarget = await fs.realpath(target).catch(() => '');
      if (!realTarget || !realTarget.startsWith(prefix)) {
        return { ok: false, message: 'Refused to follow a link outside the notes folder.' };
      }
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') return { ok: false, message: 'Could not inspect the target file.' };
  }
  return { ok: true, target };
}

/** Builds an obsidian://open URI for a saved file inside a vault. */
export function obsidianUriFor(vaultName, fileName) {
  if (!vaultName || !fileName) return '';
  const withoutExt = fileName.replace(/\.md$/i, '');
  return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(withoutExt)}`;
}

export const NOT_HERE = 'This folder isn’t on this computer.';

/** How a folder is written on this system. In WSL the Windows folders are under /mnt/c. */
export const folderHint = ({ isWsl: wsl = isWsl() } = {}) => (wsl ? '/mnt/c/Users/<name>/Documents/Notes' : '~/Documents/Notes');

/** The notes folder of this computer, from what the module keeps. A file from before keeps one `folder` for all. */
export function folderFor(raw, computer) {
  const own = raw?.folders?.[computer];
  if (typeof own === 'string') return own;
  return typeof raw?.folder === 'string' ? raw.folder : '';
}

const MAX_LISTED = 1000;

/**
 * The folders inside one folder, for the person's "Choose…" window. Folder names only: no files and nothing that is in
 * them. Hidden folders are never listed; one that the person typed can still be opened. Nothing is written.
 * @param {unknown} raw   A full path, or nothing for the home folder.
 */
export async function listSubfolders(raw, { home = os.homedir() } = {}) {
  // The page sends back a path that this list gave it, so it is taken as it is: a full path, nothing expanded.
  const asked = raw === undefined || raw === '' ? home : raw;
  if (typeof asked !== 'string' || asked.includes('\0') || !path.isAbsolute(asked)) return { ok: false, message: 'Counterphase can’t open that folder.' };
  const current = path.resolve(asked);
  let entries;
  try {
    entries = await fs.readdir(current, { withFileTypes: true });
  } catch {
    return { ok: false, message: 'Counterphase can’t open that folder.' };
  }
  const names = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    // A link counts when it leads to a folder, as in the system's own file windows.
    const isFolder = entry.isDirectory() || (entry.isSymbolicLink() && await fs.stat(path.join(current, entry.name)).then((one) => one.isDirectory(), () => false));
    if (isFolder) names.push(entry.name);
  }
  names.sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
  const parent = path.dirname(current);
  return {
    ok: true,
    path: current,
    parent: parent === current ? '' : parent,
    folders: names.slice(0, MAX_LISTED).map((name) => ({ name, path: path.join(current, name) })),
    isMore: names.length > MAX_LISTED,
  };
}
