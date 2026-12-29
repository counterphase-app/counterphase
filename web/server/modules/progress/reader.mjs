/**
 * Safely reads one STATUS.md inside a chosen folder.
 * - Opens only STATUS.md inside the resolved folder, never follows a symlink for STATUS.md.
 * - Caps bytes read so a huge or growing file cannot exhaust memory.
 * - Never writes to the folder and never runs any external command.
 * - Keeps the last good state when a file is missing, half-written, broken, huge or a link.
 */
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { normalizeFolderPath } from '../../folder-path.mjs';
import { scanFolderActivity } from './activity.mjs';
import { isFinished, parseStatus } from './format.mjs';
import { inspectRulesFiles } from './rules-file.mjs';

export const STATUS_FILE = 'STATUS.md';
export const MAX_BYTES = 200_000;
export const STALE_DAYS = 3;
export const ACTIVITY_STALE_MS = 2 * 60 * 60 * 1000; // 2 hours of newer file/git activity
const DAY = 86_400_000;
const utf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * Resolves a user-chosen folder path and confirms it is a readable directory.
 * @param {string} folderPath
 * @returns {Promise<{ ok: true, realFolder: string } | { ok: false, kind: string, message: string }>}
 */
export async function resolveFolder(folderPath) {
  if (typeof folderPath !== 'string' || !folderPath.trim()) {
    return { ok: false, kind: 'invalid', message: 'Choose a folder path.' };
  }
  const normalized = normalizeFolderPath(folderPath);
  if (!normalized) {
    return { ok: false, kind: 'invalid', message: 'Choose a folder path.' };
  }
  if (!path.isAbsolute(normalized)) {
    return { ok: false, kind: 'invalid', message: 'Use a full folder path.' };
  }
  try {
    const realFolder = await fs.realpath(normalized);
    const stat = await fs.stat(realFolder);
    if (!stat.isDirectory()) return { ok: false, kind: 'not_folder', message: 'That path is not a folder.' };
    return { ok: true, realFolder };
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, kind: 'missing', message: 'That folder could not be found.' };
    if (err?.code === 'EACCES' || err?.code === 'EPERM') return { ok: false, kind: 'permission', message: 'Counterphase cannot open that folder.' };
    return { ok: false, kind: 'unreadable', message: 'That folder could not be opened.' };
  }
}

/**
 * Reads STATUS.md directly inside `realFolder`, refusing symlinks and files over MAX_BYTES.
 * @param {string} realFolder
 * @returns {Promise<{ ok: true, source: string, mtimeMs: number } | { ok: false, kind: string, message: string }>}
 */
async function readRawStatus(realFolder) {
  const filePath = path.join(realFolder, STATUS_FILE);
  // First check lstat so symlinks get a clear message even on platforms where O_NOFOLLOW returns EMLINK/ELOOP.
  let linkStat;
  try {
    linkStat = await fs.lstat(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, kind: 'missing', message: 'No STATUS.md file is in this folder.' };
    if (err?.code === 'EACCES' || err?.code === 'EPERM') return { ok: false, kind: 'permission', message: 'STATUS.md could not be opened.' };
    return { ok: false, kind: 'unreadable', message: 'STATUS.md could not be read.' };
  }
  if (linkStat.isSymbolicLink()) {
    return { ok: false, kind: 'symlink', message: 'STATUS.md is a link to another place, so Counterphase did not read it.' };
  }
  if (!linkStat.isFile()) {
    return { ok: false, kind: 'not_file', message: 'STATUS.md is not a plain file.' };
  }

  let handle;
  try {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
    handle = await fs.open(filePath, flags);
    const stat = await handle.stat();
    if (!stat.isFile()) return { ok: false, kind: 'not_file', message: 'STATUS.md is not a plain file.' };
    if (stat.size > MAX_BYTES) return { ok: false, kind: 'huge', message: 'STATUS.md is too large to read safely.' };

    // Read up to MAX_BYTES + 1 so a file that grows mid-read is caught.
    const buf = Buffer.alloc(Math.min(stat.size + 1, MAX_BYTES + 1));
    let total = 0;
    while (total < MAX_BYTES + 1) {
      const { bytesRead } = await handle.read(buf, total, buf.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > MAX_BYTES) return { ok: false, kind: 'huge', message: 'STATUS.md is too large to read safely.' };
      if (total === buf.length && total < MAX_BYTES + 1) {
        // Check if more bytes were appended concurrently.
        const probe = Buffer.alloc(1);
        const extra = await handle.read(probe, 0, 1, total);
        if (extra.bytesRead > 0) return { ok: false, kind: 'half_written', message: 'STATUS.md changed while it was being read.' };
        break;
      }
    }
    const slice = buf.subarray(0, total);
    if (slice.includes(0)) return { ok: false, kind: 'broken', message: 'STATUS.md is not plain text.' };
    let source;
    try {
      source = utf8.decode(slice);
    } catch {
      return { ok: false, kind: 'broken', message: 'STATUS.md is not valid UTF-8 text.' };
    }
    return { ok: true, source, mtimeMs: Math.round(stat.mtimeMs) };
  } catch (err) {
    if (err?.code === 'ELOOP' || err?.code === 'EMLINK') {
      return { ok: false, kind: 'symlink', message: 'STATUS.md is a link to another place, so Counterphase did not read it.' };
    }
    if (err?.code === 'ENOENT') return { ok: false, kind: 'missing', message: 'No STATUS.md file is in this folder.' };
    return { ok: false, kind: 'unreadable', message: 'STATUS.md could not be read.' };
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** Key identifying an entry for tracking when it last changed without running Git. */
const needKey = (need) => `need:${need.title}|${need.blocks}|${need.due}|${need.how}`;
const stepKey = (step) => `step:${step.state}:${step.title}|${step.by}|${step.for}|${step.due}|${step.proof}`;

/**
 * Checks whether a parsed STATUS.md looks empty, half-written or unusable.
 * A file with a title and closed comments that has steps/needs (or no problems) is usable.
 */
function usabilityIssue(source, parsed) {
  if (!source.trim()) return { kind: 'half_written', message: 'STATUS.md is empty.' };
  if (parsed.unclosedComment) return { kind: 'half_written', message: 'STATUS.md looks half-written.' };
  if (!parsed.title) return { kind: 'broken', message: 'STATUS.md has no project name.' };
  if (parsed.steps.length === 0 && parsed.needs.length === 0 && parsed.problems.length > 0) {
    return { kind: 'broken', message: 'STATUS.md could not be understood.' };
  }
  return null;
}

/**
 * Reads a project folder and merges with its previous snapshot so a broken, half-written,
 * huge or missing file keeps the last good state and reports the issue clearly.
 *
 * @param {{
 *   id: string,
 *   folder: string,
 *   previous?: any,
 *   entryTimes?: Map<string, number>,
 *   now?: () => number,
 * }} input
 */
export async function readProject({
  id,
  folder,
  previous = null,
  entryTimes = new Map(),
  now = Date.now,
  activityStaleMs = ACTIVITY_STALE_MS,
}) {
  const at = now();
  const folderName = path.basename(folder) || id;

  const keepLast = (kind, message, rules = null) => {
    // Since when, so that the same trouble looks the same at every check and tells nobody anything new.
    const since = previous?.issue?.kind === kind ? previous.issue.at : at;
    const issue = { kind, message: previous?.hasGood ? `${message} Showing the last good state.` : message, at: since };
    if (previous?.hasGood) {
      const open = previous.steps.some((step) => !isFinished(step.state));
      return {
        project: {
          ...previous,
          stale: open && previous.updated !== null && at - previous.updated > STALE_DAYS * DAY,
          statusOutOfDate: Boolean(previous.statusOutOfDate),
          lastActivityAt: previous.lastActivityAt ?? null,
          issue,
          ...(rules ? { rules } : {}),
        },
        entryTimes,
      };
    }
    return {
      project: {
        id,
        folder,
        title: folderName,
        goal: '',
        doneLooksLike: '',
        doneLooksLikeChange: null,
        latestUpdate: '',
        latestUpdateAt: null,
        owner: '',
        due: '',
        needs: [],
        steps: [],
        problems: [{ line: 0, reason: message, text: '' }],
        updated: null,
        finished: false,
        stale: true,
        statusOutOfDate: false,
        lastActivityAt: null,
        hasGood: false,
        issue,
        ...(rules ? { rules } : {}),
      },
      entryTimes,
    };
  };

  const resolved = await resolveFolder(folder);
  if (!resolved.ok) return keepLast(resolved.kind, resolved.message);

  const [raw, rulesInfo] = await Promise.all([
    readRawStatus(resolved.realFolder),
    inspectRulesFiles(resolved.realFolder),
  ]);
  const rules = { hasRule: rulesInfo.hasRule, activeFiles: rulesInfo.activeFiles };
  if (!raw.ok) return keepLast(raw.kind, raw.message, rules);

  const parsed = parseStatus(raw.source);
  const bad = usabilityIssue(raw.source, parsed);
  if (bad) return keepLast(bad.kind, bad.message, rules);

  const activity = await scanFolderActivity(resolved.realFolder);
  const lastActivityAt = activity.newestActivityMs > 0 ? activity.newestActivityMs : null;

  const nextTimes = new Map();
  const stamp = (key, on) => {
    if (on) return Date.parse(on);
    const known = entryTimes.get(key);
    const time = known ?? raw.mtimeMs;
    nextTimes.set(key, time);
    return time;
  };

  const needs = parsed.needs.map((need) => ({ ...need, changed: stamp(needKey(need), need.on) }));
  const steps = parsed.steps.map((step) => ({ ...step, changed: stamp(stepKey(step), step.on) }));
  const open = steps.some((step) => !isFinished(step.state));
  const updated = raw.mtimeMs;

  const prevDone = previous?.hasGood ? (previous.doneLooksLike || '') : '';
  let doneLooksLikeChange = previous?.hasGood ? (previous.doneLooksLikeChange || null) : null;
  if (previous?.hasGood && prevDone && parsed.doneLooksLike && parsed.doneLooksLike !== prevDone) {
    doneLooksLikeChange = {
      by: 'agent',
      ...(parsed.owner ? { agent: parsed.owner } : {}),
      previous: prevDone,
      at: updated,
    };
  }

  let latestUpdate = parsed.latestUpdate || '';
  let latestUpdateAt = latestUpdate ? updated : null;
  if (!latestUpdate && steps.length) {
    const activeSteps = steps.filter((s) => s.state === 'now');
    const pool = activeSteps.length ? activeSteps : steps;
    const latestStep = [...pool].sort((a, b) => (b.changed || 0) - (a.changed || 0))[0];
    if (latestStep) {
      latestUpdate = latestStep.proof ? `${latestStep.title} — ${latestStep.proof}` : latestStep.title;
      latestUpdateAt = latestStep.changed || updated;
    }
  }

  const statusOutOfDate = Boolean(lastActivityAt && lastActivityAt - updated > activityStaleMs);

  return {
    project: {
      id,
      folder,
      title: parsed.title,
      goal: parsed.goal,
      doneLooksLike: parsed.doneLooksLike || '',
      doneLooksLikeChange,
      latestUpdate,
      latestUpdateAt,
      owner: parsed.owner,
      due: parsed.due,
      needs,
      steps,
      problems: parsed.problems,
      updated,
      finished: !open && steps.length > 0,
      stale: open && at - updated > STALE_DAYS * DAY,
      statusOutOfDate,
      lastActivityAt,
      hasGood: true,
      issue: null,
      rules,
    },
    entryTimes: nextTimes,
  };
}
