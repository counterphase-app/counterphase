/**
 * Lightweight, bounded activity inspection for a followed project folder.
 * Used by both the server staleness check and the Claude Code Stop hook.
 * Never writes to the folder and skips symlinks, dependency folders and STATUS.md itself.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { STATUS_FILE } from './reader.mjs';

const execFileAsync = promisify(execFile);

export const DEFAULT_MAX_DEPTH = 4;
export const DEFAULT_MAX_ENTRIES = 1500;
export const DEFAULT_SCAN_MS = 120;

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.cache',
  '.turbo',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  'out',
  'target',
  '.build',
  'DerivedData',
]);

const isStatusFileName = (name) =>
  name === STATUS_FILE || name.startsWith(`${STATUS_FILE}.`) || name.startsWith(`.${STATUS_FILE}.`);

/**
 * Reads the mtime of STATUS.md directly inside `realFolder` without following symlinks.
 * Returns 0 if STATUS.md is missing, unreadable, or a symlink.
 * @param {string} realFolder
 * @returns {Promise<number>}
 */
export async function readStatusMtimeMs(realFolder) {
  try {
    const stat = await fs.lstat(path.join(realFolder, STATUS_FILE));
    if (stat.isSymbolicLink() || !stat.isFile()) return 0;
    return Math.round(stat.mtimeMs);
  } catch {
    return 0;
  }
}

/**
 * Resolves the git metadata directory for `realFolder` (supports standard `.git/` and worktree `.git` files).
 * @param {string} realFolder
 * @returns {Promise<string | null>}
 */
async function resolveGitDir(realFolder) {
  const dotGit = path.join(realFolder, '.git');
  let stat;
  try {
    stat = await fs.lstat(dotGit);
  } catch {
    return null;
  }
  if (stat.isDirectory()) return dotGit;
  if (!stat.isFile() || stat.size > 4096) return null;
  try {
    const text = await fs.readFile(dotGit, 'utf8');
    const match = /^gitdir:\s*(.+)$/m.exec(text);
    if (!match) return null;
    const raw = match[1].trim();
    return path.isAbsolute(raw) ? raw : path.resolve(realFolder, raw);
  } catch {
    return null;
  }
}

/**
 * Reads recent Git metadata mtime without spawning a subprocess.
 * @param {string} realFolder
 * @returns {Promise<{ hasGit: boolean, gitActivityMs: number }>}
 */
export async function readGitMetaActivityMs(realFolder) {
  const gitDir = await resolveGitDir(realFolder);
  if (!gitDir) return { hasGit: false, gitActivityMs: 0 };
  const probes = ['index', 'HEAD', path.join('logs', 'HEAD'), 'MERGE_HEAD'];
  let newest = 0;
  await Promise.all(probes.map(async (rel) => {
    try {
      const stat = await fs.stat(path.join(gitDir, rel));
      if (stat.isFile() && stat.mtimeMs > newest) newest = stat.mtimeMs;
    } catch {
      // Missing probe file is normal (e.g. fresh repo without logs/HEAD or MERGE_HEAD).
    }
  }));
  return { hasGit: true, gitActivityMs: Math.round(newest) };
}

/**
 * Scans `realFolder` up to `maxDepth` and `maxEntries` for the newest non-STATUS.md file mtime,
 * combined with Git metadata activity (if `.git` is present).
 * @param {string} realFolder
 * @param {{ maxDepth?: number, maxEntries?: number, deadlineMs?: number }} [options]
 * @returns {Promise<{ newestFileMtimeMs: number, gitActivityMs: number, newestActivityMs: number, hasGit: boolean, truncated: boolean }>}
 */
export async function scanFolderActivity(realFolder, {
  maxDepth = DEFAULT_MAX_DEPTH,
  maxEntries = DEFAULT_MAX_ENTRIES,
  deadlineMs = DEFAULT_SCAN_MS,
} = {}) {
  const stopAt = Date.now() + Math.max(10, deadlineMs);
  let newestFileMtimeMs = 0;
  let visited = 0;
  let truncated = false;

  const gitMetaPromise = readGitMetaActivityMs(realFolder);

  async function walk(dir, depth) {
    if (visited >= maxEntries || Date.now() > stopAt) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (visited >= maxEntries || Date.now() > stopAt) {
        truncated = true;
        return;
      }
      const { name } = entry;
      if (!name || name === '.DS_Store') continue;
      if (depth === 0 && isStatusFileName(name)) continue;
      if (entry.isSymbolicLink()) continue;
      visited += 1;
      const full = path.join(dir, name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(name) || name.startsWith('.')) continue;
        if (depth + 1 < maxDepth) await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const stat = await fs.lstat(full);
        if (!stat.isSymbolicLink() && stat.isFile() && stat.mtimeMs > newestFileMtimeMs) {
          newestFileMtimeMs = stat.mtimeMs;
        }
      } catch {
        // Ignore vanished or unreadable files.
      }
    }
  }

  await walk(realFolder, 0);
  const { hasGit, gitActivityMs } = await gitMetaPromise;
  const roundedFiles = Math.round(newestFileMtimeMs);
  const newestActivityMs = Math.max(roundedFiles, gitActivityMs);
  return {
    newestFileMtimeMs: roundedFiles,
    gitActivityMs,
    newestActivityMs,
    hasGit,
    truncated,
  };
}

/**
 * Extracts the relative file path from one `git status --porcelain` line.
 * @param {string} line
 */
function porcelainPath(line) {
  let raw = line.slice(3).trim();
  const arrow = raw.lastIndexOf(' -> ');
  if (arrow >= 0) raw = raw.slice(arrow + 4).trim();
  if (raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);
  return raw;
}

/**
 * Runs a fast, bounded `git status --porcelain` on `realFolder`, excluding STATUS.md.
 * Returns `null` if `.git` is absent or git fails/times out.
 * @param {string} realFolder
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ lines: string[], text: string, changedPaths: string[] } | null>}
 */
export async function readGitPorcelain(realFolder, { timeoutMs = 150 } = {}) {
  const gitDir = await resolveGitDir(realFolder);
  if (!gitDir) return null;
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['--no-optional-locks', '-C', realFolder, 'status', '--porcelain', '--untracked-files=normal'],
      {
        timeout: Math.max(25, timeoutMs),
        maxBuffer: 256 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0' },
      },
    );
    const lines = String(stdout || '')
      .split(/\r?\n/)
      .filter(Boolean)
      .filter((line) => {
        const rel = porcelainPath(line);
        return rel && rel !== STATUS_FILE && !isStatusFileName(path.basename(rel));
      });
    const changedPaths = lines.map(porcelainPath).filter(Boolean);
    return { lines, text: lines.join('\n'), changedPaths };
  } catch {
    return null;
  }
}

/**
 * Finds the newest mtime among `relPaths` inside `realFolder` (useful when git reports
 * changed files deeper than `scanFolderActivity`'s default depth).
 * @param {string} realFolder
 * @param {string[]} relPaths
 * @returns {Promise<number>}
 */
export async function newestMtimeOfPaths(realFolder, relPaths) {
  let newest = 0;
  for (const rel of relPaths.slice(0, 60)) {
    const full = path.resolve(realFolder, rel);
    if (!full.startsWith(realFolder + path.sep) && full !== realFolder) continue;
    try {
      const stat = await fs.lstat(full);
      if (!stat.isSymbolicLink() && stat.isFile() && stat.mtimeMs > newest) {
        newest = stat.mtimeMs;
      }
    } catch {
      // Deleted file or directory entry.
    }
  }
  return Math.round(newest);
}
