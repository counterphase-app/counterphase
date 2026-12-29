/**
 * Read-only local scanner for Claude Code transcripts (~/.claude) and Codex rollouts (~/.codex).
 * - Each source is strictly off until switched on: zero filesystem calls while off.
 * - Never reads settings, credentials, tokens, keys or SQLite databases.
 * - Refuses symlinks and caps file count, directory depth, recency (48 h) and tail read (64 KB).
 * - Keeps only repo/branch, short last line (<= 160 chars) and verbatim question (<= 400 chars).
 */
import crypto from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { folderKey, threadKey } from './project-index.mjs';

import {
  describeWorkspace,
  extractExplicitT3Link,
  formatPlace,
  isDefaultTabTitle,
  isMachineName,
  isT3WorktreePath,
  MAX_CLAUDE_SESSIONS,
  MAX_CODEX_DEPTH,
  MAX_CODEX_SESSIONS,
  MAX_LINE_LENGTH,
  oneLine,
  parseClaudeTranscriptTail,
  parseCodexRolloutTail,
  readBoundedTail,
  RECENT_MS,
  t3IdsFromLayout,
  TAIL_BYTES,
} from './attention.mjs';

const MAX_SESSION_JSON_BYTES = 16 * 1024;
const MAX_DIR_ENTRIES = 500;
const STALE_WORKING_MS = 30 * 60 * 1000;
const CODEX_IDLE_REPLY_MS = 3 * 60 * 1000;

/**
 * Opt-in coverage accumulator. Pass a fresh plain object as `coverage` to any
 * scanner entry point and, after the scan, it holds only `truncated: true` when
 * a session cap, directory/depth cap, or a bounded tail read actually dropped
 * data. No counts, paths, session ids or other metadata are ever written, so a
 * coverage object is safe to forward straight to `logFacts(rows, grant, coverage)`.
 */
function noteTruncated(coverage) {
  if (coverage && typeof coverage === 'object' && !Array.isArray(coverage)) {
    coverage.truncated = true;
  }
}

/** Default source folders matching the Mac app. */
export function defaultSourceDirs(homeDir = os.homedir()) {
  return {
    claudeDir: path.join(homeDir, '.claude'),
    codexDir: path.join(homeDir, '.codex'),
  };
}

/** Stable digest for a waiting question so one notice fires per question and never repeats. */
export function questionDigest(sessionId, question) {
  if (!question) return '';
  return crypto.createHash('sha256').update(`${sessionId}\0${question}`).digest('hex').slice(0, 16);
}

/** Reads a small plain JSON file without following symlinks. Fails closed (null). */
async function readSmallJson(filePath, maxBytes = MAX_SESSION_JSON_BYTES) {
  let linkStat;
  try {
    linkStat = await fs.lstat(filePath);
  } catch {
    return null;
  }
  if (linkStat.isSymbolicLink() || !linkStat.isFile() || linkStat.size <= 0 || linkStat.size > maxBytes) {
    return null;
  }
  let handle;
  try {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
    handle = await fs.open(filePath, flags);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) return null;
    const buf = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buf, 0, stat.size, 0);
    const parsed = JSON.parse(buf.subarray(0, bytesRead).toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** Checks whether `dirPath` exists as a non-symlink directory. */
async function isPlainDirectory(dirPath) {
  try {
    const stat = await fs.lstat(dirPath);
    return !stat.isSymbolicLink() && stat.isDirectory();
  } catch {
    return false;
  }
}

/** Checks whether a working directory exists on disk so "Open folder" can reveal it. */
async function existingFolder(folderPath) {
  if (typeof folderPath !== 'string' || !folderPath || !path.isAbsolute(folderPath)) return '';
  try {
    const real = await fs.realpath(folderPath);
    const stat = await fs.stat(real);
    return stat.isDirectory() ? real : '';
  } catch {
    return '';
  }
}

function cleanTitle(raw, owner) {
  const t = oneLine(String(raw || ''), 120);
  if (!t || t === '(untitled)' || isMachineName(t, owner) || isDefaultTabTitle(t)) return '';
  return t;
}

/**
 * Scans Claude Code transcripts in `<claudeDir>/projects/<folder>/<session>.jsonl` (plus optional `<claudeDir>/sessions/<pid>.json`).
 * Never reads settings.json, credentials, or subagent transcripts.
 * `coverage` (opt-in) receives `truncated: true` when a cap or bounded tail read dropped data.
 */
export async function scanClaudeSessions({ claudeDir, now = Date.now, owner, tailBytes = TAIL_BYTES, coverage, health } = {}) {
  if (!claudeDir) return [];
  const at = now();
  const cutoff = at - RECENT_MS;
  let truncated = false;

  // 1. Optional session descriptors (<claudeDir>/sessions/*.json), capped at MAX_CLAUDE_SESSIONS.
  /** @type {Map<string, any>} */
  const descriptors = new Map();
  const sessionsDir = path.join(claudeDir, 'sessions');
  const hasDescriptors = await isPlainDirectory(sessionsDir);
  if (hasDescriptors) {
    const entries = await fs.readdir(sessionsDir, { withFileTypes: true }).catch(() => {
      if (health) health.unavailable = true;
      return [];
    });
    let readCount = 0;
    for (const entry of entries) {
      if (readCount >= MAX_CLAUDE_SESSIONS) break;
      if (!entry.name.endsWith('.json') || entry.isSymbolicLink()) continue;
      readCount += 1;
      const data = await readSmallJson(path.join(sessionsDir, entry.name));
      if (!data || typeof data.sessionId !== 'string' || !data.sessionId.trim()) continue;
      descriptors.set(data.sessionId.trim(), {
        sessionId: data.sessionId.trim(),
        cwd: typeof data.cwd === 'string' ? data.cwd : '',
        name: typeof data.name === 'string' ? data.name : '',
        status: typeof data.status === 'string' ? data.status.toLowerCase() : '',
        entrypoint: typeof data.entrypoint === 'string' ? data.entrypoint.toLowerCase() : '',
        updatedAt: Number(data.statusUpdatedAt || data.updatedAt) || 0,
        t3Link: extractExplicitT3Link(data) || '',
      });
    }
  }

  const files = await claudeFiles(claudeDir, cutoff, health);
  if (health && !hasDescriptors && !files.available) health.unavailable = true;
  truncated ||= files.truncated;
  const capped = files.capped;

  const out = [];
  for (const item of capped) {
    if (item.size > tailBytes) truncated = true;
    const tailText = await readBoundedTail(item.filePath, tailBytes);
    if (!tailText.trim()) continue;
    const parsed = parseClaudeTranscriptTail(tailText);
    const sessionId = parsed.sessionId || item.sessionId;
    const desc = descriptors.get(sessionId) || descriptors.get(item.sessionId) || null;
    const cwd = parsed.cwd || desc?.cwd || '';
    const ws = cwd ? await describeWorkspace(cwd, { owner }) : { project: '', branch: null, folder: '', root: null, isT3Worktree: false };
    const project = ws.project || '';
    const branch = (parsed.branch && !isMachineName(parsed.branch, owner) ? parsed.branch : '') || ws.branch || '';
    const place = formatPlace(project, branch, owner) || 'Claude Code session';

    const layoutT3 = t3IdsFromLayout(cwd);
    const link = desc?.t3Link || parsed.t3Link || layoutT3?.link || '';
    const isT3 = Boolean(desc?.entrypoint === 't3-code' || parsed.isT3 || ws.isT3Worktree || layoutT3 || link);
    const agent = isT3 ? 'T3 Code' : 'Claude Code';
    const lastActiveAt = Math.max(item.mtimeMs, parsed.lastTimestamp || 0, desc?.updatedAt || 0);
    const openFolder = await existingFolder(cwd || ws.root || '');

    const isBusy = desc?.status === 'busy' && at - lastActiveAt < STALE_WORKING_MS;
    const needsYou = !isBusy && Boolean(parsed.needsYou && parsed.question);
    const state = needsYou ? 'needs_you' : isBusy ? 'working' : 'replied';
    const id = `claude:${sessionId}`;

    out.push({
      id,
      source: 'claude',
      sessionId,
      agent,
      hostedBy: isT3 ? 't3-code' : '',
      project: !isMachineName(project, owner) ? project : '',
      branch,
      place,
      title: cleanTitle(parsed.title || desc?.name || '', owner),
      lastLine: parsed.lastLine || (needsYou ? oneLine(parsed.question, MAX_LINE_LENGTH) : ''),
      state,
      needsYou,
      question: needsYou ? parsed.question : '',
      questionKey: needsYou ? questionDigest(id, parsed.question) : '',
      lastActiveAt,
      model: parsed.model || '',
      link,
      folderPath: openFolder,
      folderKey: folderKey(openFolder || cwd),
      projectFolderKey: folderKey(ws.root),
      threadKey: threadKey('claude', sessionId),
      folderName: openFolder ? path.basename(openFolder) : (ws.folder && !isMachineName(ws.folder, owner) ? ws.folder : ''),
    });
  }

  if (truncated) noteTruncated(coverage);
  return out;
}

/**
 * Scans Codex rollout JSONL files under `<codexDir>/sessions/` (depth <= 4).
 * Never reads auth.json, config.toml, hooks.json or SQLite files.
 * `coverage` (opt-in) receives `truncated: true` when a cap or bounded tail read dropped data.
 */
export async function scanCodexSessions({ codexDir, now = Date.now, owner, tailBytes = TAIL_BYTES, coverage, health } = {}) {
  if (!codexDir) return [];
  const sessionsDir = path.join(codexDir, 'sessions');
  if (!(await isPlainDirectory(sessionsDir))) {
    if (health) health.unavailable = true;
    return [];
  }

  const at = now();
  const cutoff = at - RECENT_MS;
  /** @type {{ filePath: string, fileName: string, mtimeMs: number, size: number }[]} */
  const candidates = [];
  let visited = 0;
  let truncated = false;

  async function walk(dir, depth) {
    if (depth > MAX_CODEX_DEPTH) {
      truncated = true;
      return;
    }
    if (visited >= MAX_DIR_ENTRIES) {
      truncated = true;
      return;
    }
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => {
      if (health) health.unavailable = true;
      return [];
    });
    for (const entry of entries) {
      if (visited >= MAX_DIR_ENTRIES) {
        truncated = true;
        return;
      }
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_CODEX_DEPTH) {
          visited += 1;
          await walk(full, depth + 1);
        } else {
          truncated = true;
        }
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      let stat;
      try {
        stat = await fs.lstat(full);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      const mtimeMs = Math.round(stat.mtimeMs);
      if (mtimeMs < cutoff) continue;
      candidates.push({ filePath: full, fileName: entry.name, mtimeMs, size: stat.size });
    }
  }

  await walk(sessionsDir, 0);
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const capped = candidates.slice(0, MAX_CODEX_SESSIONS);
  if (candidates.length > MAX_CODEX_SESSIONS) truncated = true;

  const out = [];
  for (const item of capped) {
    if (item.size > tailBytes) truncated = true;
    const tailText = await readBoundedTail(item.filePath, tailBytes);
    if (!tailText.trim()) continue;
    const parsed = parseCodexRolloutTail(tailText);
    if (parsed.isSubagent) continue;

    const sessionId = parsed.sessionId || item.fileName.slice(0, -'.jsonl'.length);
    const cwd = parsed.cwd || '';
    const ws = cwd ? await describeWorkspace(cwd, { owner }) : { project: '', branch: null, folder: '', root: null, isT3Worktree: false };
    const project = ws.project || '';
    const branch = (parsed.branch && !isMachineName(parsed.branch, owner) ? parsed.branch : '') || ws.branch || '';
    const place = formatPlace(project, branch, owner) || 'Codex session';

    const layoutT3 = t3IdsFromLayout(cwd);
    const link = parsed.t3Link || layoutT3?.link || '';
    const isT3 = Boolean(parsed.isT3 || ws.isT3Worktree || layoutT3 || link);
    const agent = isT3 ? 'T3 Code' : 'Codex';
    const lastActiveAt = Math.max(item.mtimeMs, parsed.lastTimestamp || 0);
    const openFolder = await existingFolder(cwd || ws.root || '');

    const idleMs = at - item.mtimeMs;
    const isWorking = !parsed.endedExplicitly && parsed.lastKind !== 'assistant' && idleMs < CODEX_IDLE_REPLY_MS;
    const needsYou = !isWorking && Boolean(parsed.needsYou && parsed.question);
    const state = needsYou ? 'needs_you' : isWorking ? 'working' : 'replied';
    const id = `codex:${sessionId}`;

    out.push({
      id,
      source: 'codex',
      sessionId,
      agent,
      hostedBy: isT3 ? 't3-code' : '',
      project: !isMachineName(project, owner) ? project : '',
      branch,
      place,
      title: cleanTitle(parsed.title || '', owner),
      lastLine: parsed.lastLine || (needsYou ? oneLine(parsed.question, MAX_LINE_LENGTH) : ''),
      state,
      needsYou,
      question: needsYou ? parsed.question : '',
      questionKey: needsYou ? questionDigest(id, parsed.question) : '',
      lastActiveAt,
      model: parsed.model || '',
      link,
      folderPath: openFolder,
      folderKey: folderKey(openFolder || cwd),
      projectFolderKey: folderKey(ws.root),
      threadKey: threadKey('codex', sessionId),
      folderName: openFolder ? path.basename(openFolder) : (ws.folder && !isMachineName(ws.folder, owner) ? ws.folder : ''),
    });
  }

  if (truncated) noteTruncated(coverage);
  return out;
}

/**
 * Scans only the sources that are explicitly switched ON.
 * When a source switch is off, its folder is never touched.
 * `coverage` (opt-in) receives `truncated: true` when either source dropped data to a cap or bounded tail read.
 */
export async function scanAgentSessions({ sources, claudeDir, codexDir, now = Date.now, owner, tailBytes = TAIL_BYTES, coverage, health }) {
  const results = [];
  let truncated = false;
  if (sources?.claude === true) {
    const claudeCoverage = {};
    results.push(...(await scanClaudeSessions({ claudeDir, now, owner, tailBytes, coverage: claudeCoverage, health })));
    truncated = truncated || claudeCoverage.truncated === true;
  }
  if (sources?.codex === true) {
    const codexCoverage = {};
    results.push(...(await scanCodexSessions({ codexDir, now, owner, tailBytes, coverage: codexCoverage, health })));
    truncated = truncated || codexCoverage.truncated === true;
  }
  // Needs-you first, then most recently active.
  results.sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || b.lastActiveAt - a.lastActiveAt);
  if (truncated) noteTruncated(coverage);
  return results;
}

async function claudeFiles(claudeDir, cutoff, health) {
  let truncated = false;
  // Transcript files (<claudeDir>/projects/<projectFolder>/<session>.jsonl), newest first.
  const projectsDir = path.join(claudeDir, 'projects');
  /** @type {{ filePath: string, sessionId: string, mtimeMs: number, size: number }[]} */
  const candidates = [];
  const available = await isPlainDirectory(projectsDir);
  const readDir = (dir) => fs.readdir(dir, { withFileTypes: true }).catch((err) => {
    if (health && err.code !== 'ENOENT') health.unavailable = true;
    return [];
  });
  if (available) {
    const projDirs = await readDir(projectsDir);
    if (projDirs.length > MAX_DIR_ENTRIES) truncated = true;
    for (const dirEntry of projDirs.slice(0, MAX_DIR_ENTRIES)) {
      if (dirEntry.isSymbolicLink() || !dirEntry.isDirectory()) continue;
      const projPath = path.join(projectsDir, dirEntry.name);
      const files = await readDir(projPath);
      if (files.length > MAX_DIR_ENTRIES) truncated = true;
      for (const fileEntry of files.slice(0, MAX_DIR_ENTRIES)) {
        if (fileEntry.isSymbolicLink() || !fileEntry.isFile() || !fileEntry.name.endsWith('.jsonl')) continue;
        const filePath = path.join(projPath, fileEntry.name);
        let stat;
        try {
          stat = await fs.lstat(filePath);
        } catch {
          continue;
        }
        if (stat.isSymbolicLink() || !stat.isFile()) continue;
        const mtimeMs = Math.round(stat.mtimeMs);
        if (mtimeMs < cutoff) continue;
        const sessionId = fileEntry.name.slice(0, -'.jsonl'.length);
        candidates.push({ filePath, sessionId, mtimeMs, size: stat.size });
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const capped = candidates.slice(0, MAX_CLAUDE_SESSIONS);
  if (candidates.length > MAX_CLAUDE_SESSIONS) truncated = true;

  return { capped, truncated, available };
}

/** Read project metadata separately so old threads never become live alerts. */
export async function readClaudeProjects(claudeDir, owner) {
  const dir = path.join(claudeDir, 'projects');
  if (!(await isPlainDirectory(dir)) || await fs.realpath(dir).catch(() => '') !== dir) {
    return { threads: [], unavailable: true };
  }
  const health = {};
  const { capped, truncated } = await claudeFiles(claudeDir, 0, health);
  const threads = [];
  const workspaces = new Map();
  for (const file of capped) {
    const tail = await readBoundedTail(file.filePath, TAIL_BYTES);
    if (!tail.trim()) continue;
    const parsed = parseClaudeTranscriptTail(tail);
    const folder = path.basename(parsed.cwd || '');
    if (parsed.cwd && !workspaces.has(parsed.cwd)) workspaces.set(parsed.cwd, await describeWorkspace(parsed.cwd, { owner }));
    const ws = workspaces.get(parsed.cwd);
    threads.push({
      id: threadKey('claude', parsed.sessionId || file.sessionId),
      folderKey: folderKey(parsed.cwd), projectFolderKey: folderKey(ws?.root),
      project: cleanTitle(ws?.project || folder, owner),
      title: cleanTitle(parsed.title, owner), at: file.mtimeMs, link: parsed.t3Link || '',
    });
  }
  return { threads, truncated, ...health };
}
