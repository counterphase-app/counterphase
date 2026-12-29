/**
 * Update checker for installed Counterphase copies.
 * Reuses the installer's release source, Ed25519 signature check and version comparison.
 * Plugin and source checkouts report `applicable: false` and never contact any release server.
 */
import path from 'node:path';

import { DEFAULT_CHECK_INTERVAL_HOURS, UPDATE_COMMAND, UPDATE_WORDS } from '../../../src/shared/updates.js';
import { findInstallRoot, readInstalledVersion } from '../../commands/running-server.mjs';
import { CounterphaseError } from '../../errors.mjs';

const HOUR_MS = 3_600_000;
const DEFAULT_TIMEOUT_MS = 8_000;
const MIN_INTERVAL_HOURS = 1;
const MAX_INTERVAL_HOURS = 720;
const MAX_NOTES_CHARS = 400;

const defaultLoadRelease = () => import('../../../../packaging/plugin/lib/release.mjs');

function validIntervalHours(value) {
  const num = Number(value);
  return Number.isInteger(num) && num >= MIN_INTERVAL_HOURS && num <= MAX_INTERVAL_HOURS ? num : DEFAULT_CHECK_INTERVAL_HOURS;
}

function readNotesUrl(manifest, isTest) {
  const raw = typeof manifest?.notesUrl === 'string' ? manifest.notesUrl : '';
  if (!raw || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.protocol === 'https:') return url.href;
  if (isTest && url.protocol === 'http:' && url.hostname === '127.0.0.1') return url.href;
  return null;
}

function readNotesText(manifest) {
  if (typeof manifest?.notes !== 'string') return null;
  const trimmed = manifest.notes.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, MAX_NOTES_CHARS);
  // Legacy callers sometimes put a bare URL in `notes`; treat non-URL text as short summary.
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return null;
  return trimmed;
}

function formatUpdateCommand(launcherPath) {
  if (!launcherPath || typeof launcherPath !== 'string') return UPDATE_COMMAND;
  const clean = launcherPath.trim();
  if (!clean) return UPDATE_COMMAND;
  return /[\s"'`$\\]/.test(clean) ? `"${clean.replace(/(["\\])/g, '\\$1')}" update` : `${clean} update`;
}

async function resolveInstallCommand(explicitCommand) {
  if (typeof explicitCommand === 'string' && explicitCommand.trim()) return explicitCommand.trim();
  if (process.env.COUNTERPHASE_LAUNCHER) return formatUpdateCommand(process.env.COUNTERPHASE_LAUNCHER);
  const root = await findInstallRoot(import.meta.url).catch(() => null);
  if (!root) return UPDATE_COMMAND;
  const bin = path.join(root, 'bin', process.platform === 'win32' ? 'counterphase.cmd' : 'counterphase');
  return formatUpdateCommand(bin);
}

function readTestEnv(env = process.env) {
  const testSource = env.COUNTERPHASE_TEST_RELEASE_SOURCE || '';
  const testKey = env.COUNTERPHASE_TEST_RELEASE_KEY || '';
  const testVersion = env.COUNTERPHASE_TEST_VERSION || '';
  if (!testSource || !testKey || !testVersion) return null;
  if (!URL.canParse(testSource)) return null;
  const url = new URL(testSource);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') return null;
  return { testSource, testKey, testVersion };
}

/**
 * @param {{
 *   currentVersion?: string | null,
 *   testSource?: string,
 *   testKey?: string,
 *   confFile?: string,
 *   timeoutMs?: number,
 *   now?: () => number,
 *   loadRelease?: () => Promise<any>,
 *   autoStart?: boolean,
 * }} [options]
 * @returns {import('../../contract.mjs').ServerModule}
 */
export function createUpdatesModule(options = {}) {
  return { id: 'updates', start: (ctx) => startUpdates(ctx, options) };
}
export default createUpdatesModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function startUpdates(ctx, options = {}) {
  const { store, onWarning } = ctx;
  const now = options.now || ctx.now;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const loadRelease = options.loadRelease || defaultLoadRelease;

  let releaseLib = null;
  try {
    releaseLib = await loadRelease();
  } catch {
    releaseLib = null;
  }

  const testEnv = options.currentVersion === undefined && !options.testSource ? readTestEnv() : null;
  const testSource = options.testSource ?? testEnv?.testSource;
  const testKey = options.testKey ?? testEnv?.testKey;
  const rawVersion = options.currentVersion !== undefined
    ? options.currentVersion
    : testEnv?.testVersion ?? (await readInstalledVersion());
  const installedVersion = releaseLib && rawVersion && releaseLib.isVersion(rawVersion) ? rawVersion : null;
  const applicable = Boolean(installedVersion && releaseLib);
  const command = await resolveInstallCommand(options.command);

  const saved = (await ctx.settings.read()) || {};
  let settings = {
    enabled: saved.enabled !== false,
    intervalHours: validIntervalHours(saved.intervalHours),
    lastCheckedAt: Number.isFinite(saved.lastCheckedAt) ? saved.lastCheckedAt : null,
    lastAttemptAt: Number.isFinite(saved.lastAttemptAt) ? saved.lastAttemptAt : null,
    availableVersion: typeof saved.availableVersion === 'string' && releaseLib?.isVersion(saved.availableVersion) ? saved.availableVersion : null,
    notes: typeof saved.notes === 'string' && saved.notes.trim() ? saved.notes.trim().slice(0, MAX_NOTES_CHARS) : null,
    notesUrl: typeof saved.notesUrl === 'string' ? saved.notesUrl : null,
    dismissedVersion: typeof saved.dismissedVersion === 'string' ? saved.dismissedVersion : null,
    announcedVersion: typeof saved.announcedVersion === 'string' ? saved.announcedVersion : null,
  };

  // Clear stale cached update if the installed copy has caught up or passed it.
  if (applicable && settings.availableVersion && releaseLib.compareVersions(settings.availableVersion, installedVersion) <= 0) {
    settings = { ...settings, availableVersion: null, notes: null, notesUrl: null };
  }

  let checking = false;
  let inFlight = null;
  let stopped = false;
  let startTimer = null;
  let pollTimer = null;

  async function save(patch) {
    const next = { ...settings, ...patch };
    await ctx.settings.write(next);
    settings = next;
    store.touch();
  }

  /** Later hides the notice until a newer version arrives. */
  function isDismissed() {
    if (!settings.availableVersion) return false;
    return settings.dismissedVersion === settings.availableVersion;
  }

  function currentStatus() {
    if (!applicable) {
      return {
        applicable: false,
        enabled: false,
        intervalHours: settings.intervalHours,
        currentVersion: null,
        availableVersion: null,
        notes: null,
        notesUrl: null,
        command: null,
        lastCheckedAt: null,
        checking: false,
        dismissed: false,
        showBanner: false,
      };
    }
    const hasNewer = Boolean(settings.availableVersion && releaseLib.compareVersions(settings.availableVersion, installedVersion) > 0);
    const dismissed = hasNewer && isDismissed();
    return {
      applicable: true,
      enabled: settings.enabled,
      intervalHours: settings.intervalHours,
      currentVersion: installedVersion,
      availableVersion: hasNewer ? settings.availableVersion : null,
      notes: hasNewer ? settings.notes : null,
      notesUrl: hasNewer ? settings.notesUrl : null,
      command,
      lastCheckedAt: settings.lastCheckedAt,
      checking,
      dismissed,
      showBanner: hasNewer && !dismissed,
    };
  }

  async function checkNow({ force = false } = {}) {
    if (!applicable || stopped) return { ...currentStatus(), outcome: 'not_applicable' };
    if (inFlight) return inFlight;

    const at = now();
    const intervalMs = settings.intervalHours * HOUR_MS;
    if (!force) {
      if (!settings.enabled) return { ...currentStatus(at), outcome: 'disabled' };
      if (settings.lastAttemptAt && at - settings.lastAttemptAt < intervalMs) {
        return { ...currentStatus(at), outcome: 'throttled' };
      }
    }

    checking = true;
    store.touch();
    const finish = (outcome) => {
      checking = false;
      inFlight = null;
      if (!stopped) store.touch();
      return { ...currentStatus(), outcome };
    };
    const run = (async () => {
      const attemptAt = now();
      try {
        const source = await releaseLib.resolveReleaseSource({ testSource, testKey, confFile: options.confFile });
        const manifest = await releaseLib.fetchManifest(source, { timeoutMs });
        if (stopped) return finish('stopped');
        const isNewer = releaseLib.compareVersions(manifest.version, installedVersion) > 0;
        const nextAvailable = isNewer ? manifest.version : null;
        const nextNotes = isNewer ? readNotesText(manifest) : null;
        const nextNotesUrl = isNewer ? readNotesUrl(manifest, source.isTest) : null;
        await save({
          lastCheckedAt: attemptAt,
          lastAttemptAt: attemptAt,
          availableVersion: nextAvailable,
          notes: nextNotes,
          notesUrl: nextNotesUrl,
        });
        return finish(isNewer ? 'available' : 'up_to_date');
      } catch (err) {
        if (stopped) return finish('stopped');
        const code = err?.code || 'unreachable';
        if (code === 'bad_signature') {
          onWarning(UPDATE_WORDS.badSignatureWarning);
          await save({ lastAttemptAt: attemptAt, availableVersion: null, notes: null, notesUrl: null });
          return finish('bad_signature');
        }
        await save({ lastAttemptAt: attemptAt });
        return finish(code === 'no_official_address' ? 'unconfigured' : 'offline');
      } finally {
        checking = false;
        inFlight = null;
      }
    })();
    inFlight = run;
    return run;
  }

  function schedule() {
    clearInterval(pollTimer);
    pollTimer = null;
    if (!applicable || !settings.enabled || stopped || options.autoStart === false) return;
    const intervalMs = settings.intervalHours * HOUR_MS;
    pollTimer = setInterval(() => {
      void checkNow({ force: false });
    }, intervalMs);
    pollTimer.unref();
  }

  if (applicable && settings.enabled && options.autoStart !== false) {
    schedule();
    startTimer = setTimeout(() => {
      void checkNow({ force: false });
    }, 0);
    startTimer.unref();
  }

  return {
    status: (door) => (door.name === 'person' ? currentStatus() : {}),
    routes: [
      {
        method: 'GET',
        path: '/api/updates/status',
        door: 'person',
        handle: async () => ({ body: currentStatus() }),
      },
      {
        method: 'POST',
        path: '/api/updates/check',
        door: 'person',
        handle: async () => ({ body: await checkNow({ force: true }) }),
      },
      {
        method: 'POST',
        path: '/api/updates/later',
        door: 'person',
        handle: async () => {
          if (!applicable || !settings.availableVersion) return { body: currentStatus() };
          await save({ dismissedVersion: settings.availableVersion });
          return { body: currentStatus() };
        },
      },
      {
        method: 'POST',
        path: '/api/updates/settings',
        door: 'person',
        handle: async ({ body }) => {
          if (!body || typeof body !== 'object') throw new CounterphaseError('Expected settings object.', 'invalid_request');
          const patch = {};
          if (body.enabled !== undefined) {
            if (typeof body.enabled !== 'boolean') throw new CounterphaseError('`enabled` must be a boolean.', 'invalid_request');
            patch.enabled = body.enabled;
          }
          if (body.intervalHours !== undefined) {
            const hours = Number(body.intervalHours);
            if (!Number.isInteger(hours) || hours < MIN_INTERVAL_HOURS || hours > MAX_INTERVAL_HOURS) {
              throw new CounterphaseError(`Check interval must be between ${MIN_INTERVAL_HOURS} and ${MAX_INTERVAL_HOURS} hours.`, 'invalid_request');
            }
            patch.intervalHours = hours;
          }
          if (Object.keys(patch).length) {
            await save(patch);
            schedule();
          }
          return { body: currentStatus() };
        },
      },
      {
        method: 'GET',
        path: '/api/updates/start',
        door: 'none',
        handle: async ({ agent, by }) => {
          if (by === 'ask' || by === 'person' || !agent) return { body: { lines: [] } };
          const status = currentStatus();
          if (!status.applicable || !status.availableVersion || status.dismissed) return { body: { lines: [] } };
          if (settings.announcedVersion === status.availableVersion) return { body: { lines: [] } };
          await save({ announcedVersion: status.availableVersion });
          return { body: { lines: [UPDATE_WORDS.sessionStartLine(status.availableVersion, installedVersion, command)] } };
        },
      },
    ],
    stop: async () => {
      stopped = true;
      clearTimeout(startTimer);
      clearInterval(pollTimer);
      startTimer = null;
      pollTimer = null;
      if (inFlight) await inFlight.catch(() => {});
    },
  };
}
