/**
 * Agent sessions module: watches local Claude Code transcripts and Codex rollouts (when switched on)
 * to surface active sessions, questions needing the person, one-time notices and unanswered reminders.
 * - Works without AI and without network calls.
 * - Each session and project source requires a separate person opt-in.
 * - Strictly person-only: agents never see other agents' sessions through Counterphase.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { readProjectIndex } from './project-index.mjs';

import { CounterphaseError } from '../../errors.mjs';
import { RECENT_MS, TAIL_BYTES } from './attention.mjs';
import { defaultSourceDirs, scanAgentSessions, readClaudeProjects } from './scanner.mjs';

export const DEFAULT_REMINDER_MINUTES = 15;
export const REMINDER_OPTIONS = Object.freeze([0, 5, 15, 30, 60]);
const POLL_MS = 15_000;
const MAX_TRACKED = 300;

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const conflict = (message) => new CounterphaseError(message, 'conflict');
const notFound = (message) => new CounterphaseError(message, 'not_found');

function canRevealLocalFolder() {
  return ['darwin', 'linux', 'win32'].includes(process.platform);
}

async function revealLocalFolder(realFolder) {
  const cmd = process.platform === 'darwin'
    ? ['/usr/bin/open', [realFolder]]
    : process.platform === 'win32'
      ? ['explorer', [realFolder]]
      : ['xdg-open', [realFolder]];
  await new Promise((resolve, reject) => {
    execFile(cmd[0], cmd[1], { timeout: 10_000 }, (err) => (err ? reject(err) : resolve(undefined)));
  });
}

function normalizeTracked(raw, cutoff) {
  if (!isRecord(raw)) return {};
  const entries = [];
  for (const [id, value] of Object.entries(raw)) {
    if (typeof id !== 'string' || !id || !isRecord(value)) continue;
    if (typeof value.questionKey !== 'string' || !value.questionKey) continue;
    if (!Number.isFinite(value.since) || value.since < cutoff) continue;
    entries.push([id, {
      questionKey: value.questionKey.slice(0, 32),
      since: Math.round(value.since),
      ...(Number.isFinite(value.dismissedAt) ? { dismissedAt: Math.round(value.dismissedAt) } : {}),
    }]);
  }
  entries.sort((a, b) => b[1].since - a[1].since);
  return Object.fromEntries(entries.slice(0, MAX_TRACKED));
}

function normalizeSettings(raw, nowMs) {
  const sources = {
    claude: raw?.sources?.claude === true,
    codex: raw?.sources?.codex === true,
  };
  const rawMin = raw?.reminderMinutes;
  const reminderMinutes = Number.isInteger(rawMin) && REMINDER_OPTIONS.includes(rawMin)
    ? rawMin
    : DEFAULT_REMINDER_MINUTES;
  const tracked = normalizeTracked(raw?.tracked, nowMs - RECENT_MS);
  return { sources, reminderMinutes, tracked, claudeIndex: raw?.claudeIndex === true, t3: raw?.t3 === true, codexIndex: raw?.codexIndex === true };
}

/**
 * @param {{
 *   pollMs?: number,
 *   now?: () => number,
 *   claudeDir?: string,
 *   codexDir?: string,
 *   t3Dir?: string,
 *   owner?: Set<string>,
 *   tailBytes?: number,
 *   revealFolder?: (folder: string) => Promise<void>,
 *   canRevealFolder?: () => boolean,
 * }} [options]
 * @returns {import('../../contract.mjs').ServerModule}
 */
export function createSessionsModule(options = {}) {
  return { id: 'sessions', start: (ctx) => startSessions(ctx, options) };
}

export default createSessionsModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function startSessions(ctx, options) {
  const { store } = ctx;
  const now = options.now || ctx.now;
  const pollMs = Number.isFinite(options.pollMs) && options.pollMs > 0 ? options.pollMs : POLL_MS;
  const defaults = defaultSourceDirs();
  const claudeDir = options.claudeDir || process.env.COUNTERPHASE_CLAUDE_DIR || defaults.claudeDir;
  const codexDir = options.codexDir || process.env.COUNTERPHASE_CODEX_DIR || defaults.codexDir;
  const canReveal = options.canRevealFolder ? Boolean(options.canRevealFolder()) : canRevealLocalFolder();
  const doReveal = options.revealFolder || revealLocalFolder;
  const tailBytes = Number.isFinite(options.tailBytes) && options.tailBytes > 0 ? options.tailBytes : TAIL_BYTES;

  let saved = normalizeSettings(await ctx.settings.read(), now());
  /** @type {any[]} */
  let rawSessions = [];
  let indexes = {};
  const t3Dir = options.t3Dir || path.join(os.homedir(), '.t3', 'userdata');
  let checkedAt = 0;
  let lastFingerprint = '';
  let scanning = null;
  let scanningForced = false;
  let hasStopped = false;

  async function persist() {
    await ctx.settings.write(saved);
  }

  function anySourceOn() {
    return saved.sources.claude || saved.sources.codex || saved.claudeIndex || saved.t3 || saved.codexIndex;
  }

  function reconcileTracking(scanned, at) {
    const nextTracked = { ...saved.tracked };
    const seenIds = new Set();
    let changed = false;

    for (const s of scanned) {
      seenIds.add(s.id);
      if (s.needsYou && s.questionKey) {
        const prev = nextTracked[s.id];
        if (!prev || prev.questionKey !== s.questionKey) {
          nextTracked[s.id] = { questionKey: s.questionKey, since: at };
          changed = true;
        }
      } else if (nextTracked[s.id]) {
        delete nextTracked[s.id];
        changed = true;
      }
    }

    const cutoff = at - RECENT_MS;
    for (const [id, entry] of Object.entries(nextTracked)) {
      if (!seenIds.has(id) && entry.since < cutoff) {
        delete nextTracked[id];
        changed = true;
      }
    }

    if (changed) {
      saved = { ...saved, tracked: normalizeTracked(nextTracked, cutoff) };
    }
    return changed;
  }

  function personSessions(at = now()) {
    if (!anySourceOn()) return [];
    const delayMs = saved.reminderMinutes > 0 ? saved.reminderMinutes * 60_000 : 0;
    return rawSessions.filter(s => saved.sources[s.source]).map((s) => {
      const track = s.needsYou && s.questionKey ? saved.tracked[s.id] : null;
      const isSameQuestion = Boolean(track && track.questionKey === s.questionKey);
      const isDismissed = Boolean(isSameQuestion && track.dismissedAt);
      const activeNeed = Boolean(s.needsYou && s.questionKey && !isDismissed);
      const needsSince = activeNeed ? (isSameQuestion ? track.since : at) : null;
      const reminderDueAt = activeNeed && delayMs > 0 ? needsSince + delayMs : null;
      const reminderDue = Boolean(activeNeed && reminderDueAt !== null && at >= reminderDueAt);
      const { folderPath, ...rest } = s;
      return {
        ...rest,
        needsYou: activeNeed,
        state: activeNeed ? 'needs_you' : (s.state === 'needs_you' ? 'replied' : s.state),
        question: activeNeed ? s.question : '',
        questionKey: activeNeed ? s.questionKey : '',
        needsSince,
        reminderDueAt,
        reminderDue,
        canOpenFolder: Boolean(folderPath && canReveal),
      };
    });
  }

  function fingerprintOf(at) {
    return JSON.stringify(
      personSessions(at).map(({ id, state, needsYou, questionKey, reminderDue, lastLine, lastActiveAt, link, place }) => [
        id, state, needsYou, questionKey, reminderDue, lastLine, lastActiveAt, link, place,
      ]),
    );
  }

  let indexedAt = null;
  async function scanNow(force = false) {
    if (hasStopped) return;
    if (!anySourceOn()) {
      const had = rawSessions.length > 0;
      rawSessions = [];
      indexes = {};
      checkedAt = 0;
      const nextFp = '';
      if (had || nextFp !== lastFingerprint) {
        lastFingerprint = nextFp;
        store.touch();
      }
      return;
    }
    if (scanning) {
      if (!force || scanningForced) return scanning;
      await scanning.catch(() => {});
      return scanNow(true);
    }
    scanningForced = force;
    scanning = (async () => {
      try {
        const at = now();
        const sources = saved.sources;
        const health = {};
        const found = await scanAgentSessions({
          sources: saved.sources,
          claudeDir,
          codexDir,
          now,
          owner: options.owner,
          tailBytes,
          health,
        });
        if (hasStopped || sources !== saved.sources) return;
        if (force || indexedAt === null || at - indexedAt >= 60_000) {
          const claudeIndex = saved.claudeIndex ? await readClaudeProjects(claudeDir, options.owner) : null;
          if (hasStopped || sources !== saved.sources) return;
          indexedAt = at;
          indexes = {
            ...(claudeIndex && { claudeIndex }),
            ...(saved.t3 ? { t3: readProjectIndex('t3', t3Dir) } : {}),
            ...(saved.codexIndex ? { codexIndex: readProjectIndex('codex', codexDir) } : {}),
          };
        }
        rawSessions = found;
        checkedAt = at;
        const trackChanged = reconcileTracking(found, at);
        if (trackChanged) await persist();
        const nextFp = fingerprintOf(at) + JSON.stringify(indexes);
        if (nextFp !== lastFingerprint) {
          lastFingerprint = nextFp;
          store.touch();
        }
        return !health.unavailable && !Object.values(indexes).some((index) => index.unavailable);
      } finally {
        scanning = null;
        scanningForced = false;
      }
    })();
    return scanning;
  }

  function personStatus(at = now()) {
    return {
      sources: { ...saved.sources },
      indexes: Object.fromEntries(['claudeIndex', 't3', 'codexIndex']
        .filter(id => saved[id]).map(id => [id, indexes[id] || { threads: [], loading: true }])),
      reminderMinutes: saved.reminderMinutes,
      reminderOptions: [...REMINDER_OPTIONS],
      canRevealFolder: canReveal,
      checkedAt,
      sessions: personSessions(at),
    };
  }

  // Only scan on start if at least one source is already switched on.
  if (anySourceOn()) {
    setImmediate(() => { if (!hasStopped) void scanNow().catch(() => {}); });
  }

  const timer = setInterval(() => {
    if (!anySourceOn()) return;
    void scanNow().catch(() => {});
  }, pollMs);
  timer.unref();

  return {
    routes: [
      {
        method: 'POST',
        path: '/api/sessions/settings',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body)) throw invalid('Expected a JSON object.');
          const { claude, codex, t3 = saved.t3, claudeIndex = saved.claudeIndex, codexIndex = saved.codexIndex, reminderMinutes, ...rest } = body;
          if (typeof claudeIndex !== 'boolean' || typeof t3 !== 'boolean' || typeof codexIndex !== 'boolean') throw invalid('Choose whether to include project titles.');
          if (Object.keys(rest).length) throw invalid('That setting does not exist here.');
          const nextSources = { ...saved.sources };
          if (claude !== undefined) {
            if (typeof claude !== 'boolean') throw invalid('"claude" must be true or false.');
            nextSources.claude = claude;
          }
          if (codex !== undefined) {
            if (typeof codex !== 'boolean') throw invalid('"codex" must be true or false.');
            nextSources.codex = codex;
          }
          let nextReminder = saved.reminderMinutes;
          if (reminderMinutes !== undefined) {
            if (!Number.isInteger(reminderMinutes) || !REMINDER_OPTIONS.includes(reminderMinutes)) {
              throw invalid(`"reminderMinutes" must be one of: ${REMINDER_OPTIONS.join(', ')}.`);
            }
            nextReminder = reminderMinutes;
          }
          saved = { ...saved, sources: nextSources, t3, claudeIndex, codexIndex, reminderMinutes: nextReminder };
          rawSessions = rawSessions.filter(s => nextSources[s.source]);
          if (!claudeIndex) delete indexes.claudeIndex;
          if (!t3) delete indexes.t3;
          if (!codexIndex) delete indexes.codexIndex;
          if (scanning) await scanning;
          await persist();
          await scanNow(true);
          store.touch();
          return { body: { ok: true, ...personStatus() } };
        },
      },
      {
        method: 'POST',
        path: '/api/sessions/refresh',
        door: 'person',
        async handle() {
          const ok = await scanNow(true);
          store.touch();
          return { body: { ok: ok !== false, ...personStatus() } };
        },
      },
      {
        method: 'POST',
        path: '/api/sessions/dismiss',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.id !== 'string' || !body.id.trim()) {
            throw invalid('Name the session to dismiss.');
          }
          const id = body.id.trim();
          const current = rawSessions.find((s) => s.id === id);
          const qKey = typeof body.questionKey === 'string' && body.questionKey
            ? body.questionKey.slice(0, 32)
            : (current?.questionKey || saved.tracked[id]?.questionKey || '');
          if (!qKey) throw notFound('That session question is no longer waiting.');
          const at = now();
          const prev = saved.tracked[id];
          saved = {
            ...saved,
            tracked: {
              ...saved.tracked,
              [id]: {
                questionKey: qKey,
                since: prev && prev.questionKey === qKey ? prev.since : at,
                dismissedAt: at,
              },
            },
          };
          await persist();
          lastFingerprint = fingerprintOf(at);
          store.touch();
          return { body: { ok: true, ...personStatus(at) } };
        },
      },
      {
        method: 'POST',
        path: '/api/sessions/open-folder',
        door: 'person',
        async handle({ body }) {
          if (!canReveal) throw conflict('Opening folders isn’t supported on this server.');
          if (!isRecord(body) || typeof body.id !== 'string' || !body.id.trim()) {
            throw invalid('Name the session whose folder to open.');
          }
          const session = rawSessions.find((s) => s.id === body.id.trim());
          if (!session?.folderPath) throw notFound('No folder is available for that session.');
          let real;
          try {
            real = await fs.realpath(session.folderPath);
            const stat = await fs.stat(real);
            if (!stat.isDirectory()) throw new Error('not_dir');
          } catch {
            throw conflict('That session folder isn’t available right now.');
          }
          await doReveal(real);
          return { body: { ok: true, folderName: path.basename(real) } };
        },
      },
    ],
    // Strictly person-only: agents never see other agents' sessions.
    status(door) {
      if (door?.name !== 'person') return {};
      return personStatus();
    },
    needs({ door, at }) {
      if (door?.name !== 'person') return [];
      return personSessions(at)
        .filter((s) => s.needsYou && s.question)
        .map((s) => ({
          id: `session:${s.id}`,
          kind: /** @type {const} */ ('question'),
          title: s.title || s.place,
          detail: s.question,
          isSession: true,
          sessionId: s.id,
          sessionSource: s.source,
          questionKey: s.questionKey,
          agent: `session:${s.source}`,
          from: s.agent,
          project: s.place,
          at: s.needsSince || s.lastActiveAt,
          reminderDue: s.reminderDue,
          reminderDueAt: s.reminderDueAt,
          ...(s.link ? { link: s.link } : {}),
          canOpenFolder: s.canOpenFolder,
          folderName: s.folderName,
          priority: s.reminderDue ? 'urgent' : 'normal',
          actions: [
            { label: 'Dismiss', path: '/api/sessions/dismiss', body: { id: s.id, questionKey: s.questionKey } },
          ],
        }));
    },
    async stop() {
      hasStopped = true;
      clearInterval(timer);
      if (scanning) await scanning.catch(() => {});
    },
  };
}
