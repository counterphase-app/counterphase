/**
 * Resolves a working directory (`cwd`) to its shared git project root (via git common dir),
 * while preserving the worktree folder and branch.
 *
 * Pure filesystem inspection: never spawns `git`, never follows symlinks on git metadata files,
 * and caps metadata file reads at 4 KB.
 */
import crypto from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { CounterphaseError } from '../../errors.mjs';

const MAX_GIT_WALK = 20;
const MAX_META_BYTES = 4096;
// eslint-disable-next-line no-control-regex
const UNSAFE_RE = /[\u0000-\u001F\u007F-\u009F]/;

/** Reads a small plain (non-symlink) text file up to MAX_META_BYTES, or returns null. */
async function readSmallFile(filePath) {
  let stat;
  try {
    stat = await fs.lstat(filePath);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0 || stat.size > MAX_META_BYTES) {
    return null;
  }
  let handle;
  try {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
    handle = await fs.open(filePath, flags);
    const fdStat = await handle.stat();
    if (!fdStat.isFile() || fdStat.size <= 0 || fdStat.size > MAX_META_BYTES) return null;
    const buf = Buffer.alloc(fdStat.size);
    const { bytesRead } = await handle.read(buf, 0, fdStat.size, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function safeRealpath(target) {
  try {
    return await fs.realpath(target);
  } catch {
    return path.resolve(target);
  }
}

async function readHeadBranch(gitDir) {
  const text = await readSmallFile(path.join(gitDir, 'HEAD'));
  if (!text) return '';
  const trimmed = text.trim();
  if (!trimmed.startsWith('ref: refs/heads/')) return '';
  const branch = trimmed.slice('ref: refs/heads/'.length).trim();
  if (!branch || branch.length > 160 || UNSAFE_RE.test(branch)) return '';
  return branch;
}

/**
 * Resolves the git common dir from a worktree's gitdir.
 * Reads `<gitDir>/commondir` when present; falls back to walking up from `.../worktrees/<name>` to `.git`.
 */
async function resolveCommonDir(gitDir) {
  const realGitDir = await safeRealpath(gitDir);
  const commonText = await readSmallFile(path.join(realGitDir, 'commondir'));
  if (commonText) {
    const raw = commonText.split(/\r?\n/, 1)[0].trim();
    if (raw && !UNSAFE_RE.test(raw)) {
      const candidate = path.isAbsolute(raw) ? raw : path.resolve(realGitDir, raw);
      return safeRealpath(candidate);
    }
  }
  const parts = realGitDir.split(path.sep);
  const wtIdx = parts.lastIndexOf('worktrees');
  if (wtIdx > 0 && parts[wtIdx - 1] === '.git') {
    const candidate = parts.slice(0, wtIdx).join(path.sep) || path.sep;
    return safeRealpath(candidate);
  }
  return realGitDir;
}

function projectNameFromRoot(root) {
  const base = path.basename(root);
  if (base.endsWith('.git') && base.length > 4) return base.slice(0, -4);
  return base || root;
}

export function projectIdFor(key) {
  return `proj-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 16)}`;
}

/**
 * Resolves `cwd` into a grouped project identity + worktree folder + branch.
 * Rejects paths that exist on disk as a regular file (e.g. a transcript file).
 *
 * @param {string} cwd
 * @param {{ branchHint?: string }} [options]
 * @returns {Promise<{
 *   projectId: string,
 *   projectRoot: string,
 *   projectName: string,
 *   gitCommonDir: string | null,
 *   folder: string,
 *   branch: string,
 * }>}
 */
export async function resolveWorkspace(cwd, { branchHint = '' } = {}) {
  const normalized = path.resolve(cwd);
  let realCwd = normalized;
  let existsOnDisk = false;

  try {
    const stat = await fs.stat(normalized);
    if (!stat.isDirectory()) {
      throw new CounterphaseError('Invalid cwd.', 'invalid_request');
    }
    existsOnDisk = true;
    realCwd = await fs.realpath(normalized);
  } catch (err) {
    if (err instanceof CounterphaseError) throw err;
    // Allow synthetic non-existent folders for offline/test events without failing.
  }

  if (existsOnDisk) {
    let dir = realCwd;
    for (let step = 0; step < MAX_GIT_WALK; step += 1) {
      const dotGit = path.join(dir, '.git');
      let stat = null;
      try {
        stat = await fs.lstat(dotGit);
      } catch {
        stat = null;
      }

      if (stat && !stat.isSymbolicLink()) {
        if (stat.isDirectory()) {
          const gitCommonDir = await safeRealpath(dotGit);
          const projectRoot = path.dirname(gitCommonDir);
          const branch = (await readHeadBranch(gitCommonDir)) || branchHint;
          return {
            projectId: projectIdFor(`git:${gitCommonDir}`),
            projectRoot,
            projectName: projectNameFromRoot(projectRoot),
            gitCommonDir,
            folder: dir,
            branch,
          };
        }
        if (stat.isFile()) {
          const text = await readSmallFile(dotGit);
          const match = text && /^gitdir:\s*(.+)$/m.exec(text);
          if (match) {
            const rawGitDir = match[1].trim();
            if (rawGitDir && !UNSAFE_RE.test(rawGitDir)) {
              const gitDir = path.isAbsolute(rawGitDir) ? rawGitDir : path.resolve(dir, rawGitDir);
              const gitCommonDir = await resolveCommonDir(gitDir);
              const projectRoot = path.basename(gitCommonDir) === '.git' ? path.dirname(gitCommonDir) : gitCommonDir;
              const branch = (await readHeadBranch(gitDir)) || branchHint;
              return {
                projectId: projectIdFor(`git:${gitCommonDir}`),
                projectRoot,
                projectName: projectNameFromRoot(projectRoot),
                gitCommonDir,
                folder: dir,
                branch,
              };
            }
          }
        }
        break;
      }

      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }

  return {
    projectId: projectIdFor(`dir:${realCwd}`),
    projectRoot: realCwd,
    projectName: projectNameFromRoot(realCwd),
    gitCommonDir: null,
    folder: realCwd,
    branch: branchHint,
  };
}
