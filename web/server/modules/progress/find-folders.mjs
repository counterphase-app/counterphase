/**
 * Read-only scanner for candidate local project folders under the person's home directory.
 * - Looks up to depth 3 under `homeDir` for folders containing STATUS.md, a .git folder, or README.md with a .git sibling.
 * - Skips hidden folders, ~/Library, node_modules, key-like names, and any symlink leading outside home or into a hidden path.
 * - Returns names and paths only (never file contents), at most 40, newest-modified first.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { isHiddenPath, isKeyFile } from '../mail/attachments.mjs';

export const MAX_DEPTH = 3;
export const MAX_RESULTS = 40;
const MAX_VISITED = 4000;

/**
 * Checks whether a single file/dir entry directly inside `folder` exists without following symlinks.
 * @param {string} folder @param {string} name
 */
async function directStat(folder, name) {
  try {
    const stat = await fs.lstat(path.join(folder, name));
    if (stat.isSymbolicLink()) return null;
    return stat;
  } catch {
    return null;
  }
}

/**
 * Checks if `realFolder` qualifies as a candidate project folder (without reading any file contents).
 * @param {string} realFolder
 * @returns {Promise<{ match: boolean, mtimeMs: number, hasStatus: boolean }>}
 */
async function checkProjectFolder(realFolder) {
  const [statusStat, gitStat, readmeStat] = await Promise.all([
    directStat(realFolder, 'STATUS.md'),
    directStat(realFolder, '.git'),
    directStat(realFolder, 'README.md'),
  ]);
  const hasStatus = Boolean(statusStat?.isFile());
  const hasGitDir = Boolean(gitStat?.isDirectory());
  const hasReadmeWithGit = Boolean(readmeStat?.isFile() && (gitStat?.isDirectory() || gitStat?.isFile()));
  if (!hasStatus && !hasGitDir && !hasReadmeWithGit) return { match: false, mtimeMs: 0, hasStatus: false };

  const dirStat = await fs.stat(realFolder).catch(() => null);
  const mtimeMs = Math.max(
    dirStat?.mtimeMs || 0,
    hasStatus ? statusStat.mtimeMs : 0,
    hasGitDir ? gitStat.mtimeMs : 0,
    hasReadmeWithGit ? readmeStat.mtimeMs : 0,
  );
  return { match: true, mtimeMs: Math.round(mtimeMs), hasStatus };
}

/**
 * Lists candidate project folders under `homeDir` (defaults to `os.homedir()`).
 * Returns `{ name, path, hasStatus }` entries only, never file contents, capped at 40, newest-modified first.
 * @param {string} [homeDir]
 * @returns {Promise<{ name: string, path: string, hasStatus: boolean }[]>}
 */
export async function findProjectFolders(homeDir = os.homedir()) {
  const realHome = await fs.realpath(homeDir).catch(() => null);
  if (!realHome) return [];
  const homePrefix = realHome.endsWith(path.sep) ? realHome : realHome + path.sep;

  const seenDirs = new Set([realHome]);
  /** @type {{ name: string, path: string, hasStatus: boolean, mtimeMs: number }[]} */
  const found = [];
  let visited = 0;

  async function walk(currentDir, depth) {
    if (depth >= MAX_DEPTH || visited >= MAX_VISITED) return;
    const entries = await fs.readdir(currentDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (visited >= MAX_VISITED) return;
      const name = entry.name;
      if (!name || name.startsWith('.') || name === 'node_modules') continue;
      if (depth === 0 && name === 'Library') continue;
      if (isKeyFile(name)) continue;

      const full = path.join(currentDir, name);
      let lstat;
      try {
        lstat = await fs.lstat(full);
      } catch {
        continue;
      }
      if (!lstat.isDirectory() && !lstat.isSymbolicLink()) continue;

      let real;
      try {
        real = await fs.realpath(full);
      } catch {
        continue;
      }
      if (!real.startsWith(homePrefix)) continue;
      const rel = path.relative(realHome, real);
      if (!rel || rel.startsWith('..') || isHiddenPath(rel)) continue;
      if (isKeyFile(path.basename(real))) continue;

      const stat = lstat.isSymbolicLink() ? await fs.stat(real).catch(() => null) : lstat;
      if (!stat?.isDirectory()) continue;
      if (seenDirs.has(real)) continue;
      seenDirs.add(real);
      visited += 1;

      const check = await checkProjectFolder(real);
      if (check.match) {
        found.push({ name: path.basename(real), path: real, hasStatus: check.hasStatus, mtimeMs: check.mtimeMs });
        // Do not descend into a matched project folder (avoids vendored/nested repos).
        continue;
      }
      if (depth + 1 < MAX_DEPTH) {
        await walk(real, depth + 1);
      }
    }
  }

  await walk(realHome, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  return found.slice(0, MAX_RESULTS).map(({ name, path: folderPath, hasStatus }) => ({ name, path: folderPath, hasStatus }));
}
