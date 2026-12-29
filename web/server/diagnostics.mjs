/**
 * Safe, non-private diagnostic report builder and 50-entry error-code ring buffer
 * for Settings › About › Report a problem (`GET /api/diagnostics`, person-only).
 *
 * Strictly allowlisted fields only: never reads or emits item titles, bodies, URLs,
 * email addresses, sender/account names, notes, rules, secrets, or unshortened home paths.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { REPORT_DESTINATION } from '../src/shared/updates.js';
import { DATABASE_FILE } from './database.mjs';
import { FAILURE_REASONS } from './modules/ai/errors.mjs';
import { JOBS } from './modules/ai/jobs.mjs';
import { folderSize } from './modules/keep/space.mjs';

export const MAX_RECENT_ERRORS = 50;

/**
 * In-memory ring buffer storing only the last 50 server error codes + HTTP status + timestamp.
 * Never records request bodies, URLs, query parameters, error messages, or stack traces.
 */
export function createErrorLog(now = Date.now) {
  /** @type {{ at: number, code: string, status: number }[]} */
  const entries = [];
  return {
    record(code, status = 500) {
      const safeCode = typeof code === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(code) ? code : 'unexpected';
      const safeStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 500;
      entries.push({ at: now(), code: safeCode, status: safeStatus });
      if (entries.length > MAX_RECENT_ERRORS) entries.splice(0, entries.length - MAX_RECENT_ERRORS);
    },
    list: () => entries.map((e) => ({ ...e })),
  };
}

/**
 * Shorten paths under `home` to `~` (e.g. `~/Library/...`). Paths outside `home` are redacted
 * to `(outside home folder)` so custom folder names never leak into a diagnostic report.
 */
export function shortenHomePath(rawPath, home = os.homedir()) {
  if (!rawPath || typeof rawPath !== 'string') return 'none';
  const resolved = path.resolve(rawPath);
  const resolvedHome = home ? path.resolve(home) : '';
  if (resolvedHome) {
    if (resolved === resolvedHome) return '~';
    const prefix = resolvedHome.endsWith(path.sep) ? resolvedHome : `${resolvedHome}${path.sep}`;
    if (resolved.startsWith(prefix)) {
      const rel = resolved.slice(prefix.length).replaceAll('\\', '/');
      return `~/${rel}`;
    }
  }
  return '(outside home folder)';
}

const fmtSize = (bytes) => {
  const n = Number(bytes) || 0;
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(1)} kB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(1)} MB`;
  return `${(n / 1e9).toFixed(2)} GB`;
};

const safeToken = (val, fallback = 'unknown') => (typeof val === 'string' && /^[a-z0-9_.-]{1,40}$/i.test(val) ? val : fallback);
const isoOrNever = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : 'never');

const WEEK_MS = 7 * 86_400_000;
/** One line per kind of AI request: how many, and how many failed for each reason. Known names, codes and counts only. */
function aiRequestLines(store, at) {
  let jobs = [];
  try {
    jobs = store?.aiAttempts?.failuresSince?.(at - WEEK_MS) ?? [];
  } catch { /* The rest of the report still helps. */ }
  return jobs.map(({ job, total, reasons }) => {
    const failed = [...FAILURE_REASONS, 'unrecorded'].filter((code) => reasons[code] > 0).map((code) => `${code}=${Number(reasons[code])}`);
    return `  ${Object.hasOwn(JOBS, job) ? job : 'other'}: requests=${Number(total) || 0}, ${failed.length ? `not used: ${failed.join(', ')}` : 'all used'}`;
  });
}

/**
 * Build the plain-text diagnostic report shown verbatim to the person.
 * @param {{
 *   version?: string | null,
 *   dataDir?: string | null,
 *   logFile?: string | null,
 *   store?: any,
 *   modules?: any,
 *   backups?: any,
 *   getFeeds?: () => Promise<any[]>,
 *   doors?: any,
 *   errorLog?: ReturnType<typeof createErrorLog>,
 *   now?: () => number,
 *   home?: string,
 * }} ctx
 */
export async function buildDiagnostics({
  version = null,
  dataDir = null,
  logFile = null,
  store = null,
  modules = null,
  backups = null,
  getFeeds = null,
  doors = null,
  errorLog = null,
  now = Date.now,
  home = os.homedir(),
} = {}) {
  const at = now();
  const day = new Date(at).toISOString().slice(0, 10);
  const statusMap = modules?.status && doors?.person ? await Promise.resolve(modules.status(doors.person)).catch(() => ({})) : {};
  const moduleIds = Object.keys(statusMap).sort();

  const feeds = getFeeds ? await Promise.resolve(getFeeds()).catch(() => []) : [];
  const mailAccounts = Array.isArray(statusMap.mail?.list) ? statusMap.mail.list.length : 0;
  const calendarAccounts = Array.isArray(statusMap.calendar?.list) ? statusMap.calendar.list.length : 0;
  const aiState = statusMap.ai ? safeToken(statusMap.ai.state, 'unknown') : 'off';
  const aiMode = statusMap.ai ? safeToken(statusMap.ai.mode, 'unknown') : 'off';

  const upd = statusMap.updates || null;
  const updateSummary = upd && upd.applicable
    ? [
        `applicable=true`,
        `enabled=${Boolean(upd.enabled)}`,
        `current=${safeToken(upd.currentVersion, 'unknown')}`,
        `available=${upd.availableVersion ? safeToken(upd.availableVersion) : 'none'}`,
        `dismissed=${Boolean(upd.dismissed)}`,
        `lastChecked=${isoOrNever(upd.lastCheckedAt)}`,
      ].join(', ')
    : 'applicable=false';

  const bakDesc = backups?.describe ? await backups.describe().catch(() => null) : null;
  const backupSummary = bakDesc
    ? `on=${Boolean(bakDesc.on)}, kept=${bakDesc.backups?.length ?? 0}/${bakDesc.kept ?? 7}, lowDisk=${Boolean(bakDesc.lowDisk)}, problem=${bakDesc.problem ? (bakDesc.problem.isFull ? 'disk_full' : 'failed') : 'none'}`
    : 'unavailable';

  const fileBytes = (file) => (file ? fs.stat(file).then(({ size }) => size, () => 0) : Promise.resolve(0));
  const [dbBytes, backupsBytes, articlesBytes, picturesBytes, attachmentsBytes, logBytes] = await Promise.all([
    dataDir ? fileBytes(path.join(dataDir, DATABASE_FILE)) : 0,
    dataDir ? folderSize(path.join(dataDir, 'backups')) : 0,
    dataDir ? folderSize(path.join(dataDir, 'articles')) : 0,
    dataDir ? folderSize(path.join(dataDir, 'pictures')) : 0,
    dataDir ? folderSize(path.join(dataDir, 'attachments')) : 0,
    logFile ? Promise.all([fileBytes(logFile), fileBytes(`${logFile}.old`)]).then(([a, b]) => a + b) : 0,
  ]);

  const measured = typeof store?.measure === 'function' ? store.measure() : [];
  const errors = errorLog ? errorLog.list() : [];
  const aiRequests = aiRequestLines(store, at);

  const lines = [
    'Counterphase diagnostic report',
    REPORT_DESTINATION,
    '',
    '== System ==',
    `Version: ${version ? safeToken(version) : 'source'}`,
    `Generated: ${new Date(at).toISOString()}`,
    `OS: ${process.platform} ${process.arch} (${os.release()})`,
    `Node: ${process.version}`,
    `Uptime: ${Math.round(process.uptime())} s`,
    `Data folder: ${shortenHomePath(dataDir, home)}`,
    `Log file: ${logFile ? shortenHomePath(logFile, home) : 'none'}`,
    '',
    '== Modules & State ==',
    `Active modules: ${moduleIds.length ? moduleIds.join(', ') : 'none'}`,
    `Counts: feeds=${Array.isArray(feeds) ? feeds.length : 0}, mailAccounts=${mailAccounts}, calendarAccounts=${calendarAccounts}`,
    `AI: state=${aiState}, mode=${aiMode}`,
    `Updates: ${updateSummary}`,
    ...(statusMap.x ? [`x.droppedNotAPost: ${Number(statusMap.x.droppedNotAPost) || 0}`] : []),
    `Backups: ${backupSummary}`,
    '',
    '== Store Counts & Sizes ==',
    `database_file: ${fmtSize(dbBytes)} (${dbBytes} B)`,
    ...measured.map(({ id, count, bytes }) => `  ${safeToken(id)}: ${count !== undefined ? `count=${Number(count)}, ` : ''}size=${fmtSize(bytes)} (${Number(bytes) || 0} B)`),
    `backups_folder: ${fmtSize(backupsBytes)} (${backupsBytes} B)`,
    `articles_cache: ${fmtSize(articlesBytes)} (${articlesBytes} B)`,
    `pictures_cache: ${fmtSize(picturesBytes)} (${picturesBytes} B)`,
    `attachments_folder: ${fmtSize(attachmentsBytes)} (${attachmentsBytes} B)`,
    `server_log: ${fmtSize(logBytes)} (${logBytes} B)`,
    '',
    '== AI Requests (last 7 days) ==',
    ...(aiRequests.length ? aiRequests : ['(none)']),
    '',
    `== Recent Errors (last ${MAX_RECENT_ERRORS}) ==`,
    ...(errors.length
      ? errors.map(({ at: errAt, code, status }) => `${new Date(errAt).toISOString()}  ${code} (HTTP ${status})`)
      : ['(none)']),
  ];

  return {
    ok: true,
    filename: `counterphase-report-${day}.txt`,
    destination: REPORT_DESTINATION,
    text: `${lines.join('\n')}\n`,
  };
}
