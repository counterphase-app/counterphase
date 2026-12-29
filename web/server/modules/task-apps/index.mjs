/**
 * Outside task apps server module (`taskApps`).
 *
 * Keeps Todoist tokens ONLY in the OS credential store (never on disk, never in snapshots, never in logs).
 * Apple Reminders runs locally on macOS via `CounterphaseReminders.app` over a 0600 Unix socket in a 0700 folder,
 * launched via LaunchServices ONLY when the person clicks Connect (never at install or server start).
 * Caches the last read task list so cold starts show it immediately with zero background polling;
 * refreshes only on connect or Brief/Agenda refresh, at most once every 10 minutes.
 * Never sends task text to any AI model.
 */
import crypto from 'node:crypto';

import { createCredentialStore } from '../../credentials.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { namedZone } from '../calendar/time-zones.mjs';
import { readZone } from '../calendar/wanted.mjs';
import { addDaysIso, agentTask, cleanTaskNote, cleanTaskTitle, dayAt, enrichTask, sortTasks, validDay } from './model.mjs';
import { APPLE_REMINDERS_MESSAGES, AppleRemindersError, OUTDATED_HELPER } from './providers/apple-reminders.mjs';
import { createTaskProviders } from './providers/index.mjs';
import { bindTodoistSecret, TODOIST_CREDENTIAL_KEY, TodoistError, unbindTodoistSecret } from './providers/todoist.mjs';

export const REFRESH_TTL_MS = 10 * 60_000;
const PROPOSAL_TTL_MS = 7 * 86_400_000;
const MAX_PROPOSALS = 5;
const AGENT_LIMIT = 100;
const MAX_UNDOS = 100;
/** A dated task further ahead than this is not in what the apps are asked for, so it leaves the list. */
const AHEAD_DAYS = 7;
const PROVIDERS = new Set(['todoist', 'apple-reminders']);
const APP_NAMES = Object.freeze({ counterphase: 'Counterphase', todoist: 'Todoist', 'apple-reminders': 'Apple Reminders' });
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const APPLE_STATES = new Set(['not-asked', 'waiting', 'connected', 'denied', 'restricted']);

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/**
 * @param {{
 *   credentials?: ReturnType<typeof createCredentialStore>,
 *   fetchFn?: typeof import('../../safe-fetch.mjs').safeFetch,
 *   todoistOrigin?: string,
 *   todoistHttpsOnly?: boolean,
 *   platform?: NodeJS.Platform,
 *   refreshTtlMs?: number,
 *   appleRemindersBundlePath?: string,
 *   appleRemindersSocketPath?: string,
 *   appleRemindersAvailable?: boolean,
 *   appleRemindersLaunchHelper?: (bundlePath: string, socketPath: string) => Promise<void>,
 *   appleRemindersSendCommand?: (payload: any, opts?: any) => Promise<any>,
 * }} [options]
 * @returns {import('../../contract.mjs').ServerModule}
 */
export function createTaskAppsModule(options = {}) {
  return {
    id: 'task-apps',
    start: (ctx) => startTaskApps(ctx, options),
  };
}

export default createTaskAppsModule();

function normalizeSaved(raw) {
  const todoist = raw?.todoist && typeof raw.todoist === 'object' ? raw.todoist : {};
  const apple = raw?.appleReminders && typeof raw.appleReminders === 'object' ? raw.appleReminders : {};
  const appleConnected = Boolean(apple.connected);
  const rawAppleState = typeof apple.state === 'string' && APPLE_STATES.has(apple.state)
    ? apple.state
    : (appleConnected ? 'connected' : 'not-asked');
  // Never stay stuck in 'waiting' after a server restart.
  const appleState = rawAppleState === 'waiting' ? (appleConnected ? 'connected' : 'not-asked') : rawAppleState;

  return {
    zone: readZone(raw?.zone),
    todoist: {
      connected: Boolean(todoist.connected),
      firstName: typeof todoist.firstName === 'string' ? todoist.firstName : '',
      private: Boolean(todoist.private),
      lastRefreshAt: Number.isFinite(todoist.lastRefreshAt) ? todoist.lastRefreshAt : 0,
      projects: Array.isArray(todoist.projects) ? todoist.projects : [],
      tasks: Array.isArray(todoist.tasks) ? todoist.tasks : [],
      privateRemoteIds: Array.isArray(todoist.privateRemoteIds) ? todoist.privateRemoteIds.filter((id) => typeof id === 'string') : [],
      linkedByRemoteId: todoist.linkedByRemoteId && typeof todoist.linkedByRemoteId === 'object' ? todoist.linkedByRemoteId : {},
      basisByRemoteId: todoist.basisByRemoteId && typeof todoist.basisByRemoteId === 'object' ? todoist.basisByRemoteId : {},
      error: typeof todoist.error === 'string' ? todoist.error : '',
    },
    appleReminders: {
      connected: appleConnected,
      state: appleState,
      private: Boolean(apple.private),
      lastRefreshAt: Number.isFinite(apple.lastRefreshAt) ? apple.lastRefreshAt : 0,
      lists: Array.isArray(apple.lists) ? apple.lists : [],
      tasks: Array.isArray(apple.tasks) ? apple.tasks : [],
      privateRemoteIds: Array.isArray(apple.privateRemoteIds) ? apple.privateRemoteIds.filter((id) => typeof id === 'string') : [],
      linkedByRemoteId: apple.linkedByRemoteId && typeof apple.linkedByRemoteId === 'object' ? apple.linkedByRemoteId : {},
      basisByRemoteId: apple.basisByRemoteId && typeof apple.basisByRemoteId === 'object' ? apple.basisByRemoteId : {},
      error: typeof apple.error === 'string' ? apple.error : '',
    },
    proposals: Array.isArray(raw?.proposals) ? raw.proposals : [],
    /** “New reminders go to”. Empty until the person chooses: a connected app is then used. */
    newIn: {
      provider: Object.hasOwn(APP_NAMES, raw?.newIn?.provider) ? raw.newIn.provider : '',
      listId: typeof raw?.newIn?.listId === 'string' ? raw.newIn.listId : '',
    },
  };
}

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function startTaskApps(ctx, options) {
  const { store, now } = ctx;
  const credentials = options.credentials || createCredentialStore({ dataDir: ctx.dataDir });
  const providers = createTaskProviders({
    dataDir: ctx.dataDir || '',
    fetchFn: options.fetchFn || ctx.fetchFn,
    todoistOrigin: options.todoistOrigin,
    todoistHttpsOnly: options.todoistHttpsOnly,
    platform: options.platform,
    appleRemindersBundlePath: options.appleRemindersBundlePath,
    appleRemindersSocketPath: options.appleRemindersSocketPath,
    appleRemindersAvailable: options.appleRemindersAvailable,
    appleRemindersLaunchHelper: options.appleRemindersLaunchHelper,
    appleRemindersSendCommand: options.appleRemindersSendCommand,
  });
  const refreshTtlMs = options.refreshTtlMs ?? REFRESH_TTL_MS;
  let saved = normalizeSaved(await ctx.settings.read());
  let refreshingTodoist = null;
  let refreshingApple = null;
  let isStopped = false;
  /** Counts changes made here, so that a refresh that started before one does not bring the old list back. */
  let writes = 0;
  /** What can still be taken back, for this run of the server only. */
  const undos = new Map();
  const remember = (step) => {
    const id = `task-${crypto.randomBytes(8).toString('hex')}`;
    undos.set(id, step);
    if (undos.size > MAX_UNDOS) undos.delete(undos.keys().next().value);
    return id;
  };
  /** Why a token can't be kept on this computer, and '' when it can. Settings then says so and offers no connection. */
  const keyProblem = (await credentials.availability?.().catch(() => null))?.reason || '';

  const persist = async () => {
    await ctx.settings.write(saved);
    store.touch();
  };

  const pruneProposals = () => {
    const cutoff = now() - PROPOSAL_TTL_MS;
    const kept = saved.proposals.filter((p) => Number.isFinite(p?.at) && p.at > cutoff);
    if (kept.length !== saved.proposals.length) saved.proposals = kept;
    return saved.proposals;
  };

  /** Tasks that agents suggested have nowhere to go without a task app. */
  const dropProposals = () => {
    if (!saved.todoist.connected && !saved.appleReminders.connected) saved.proposals = [];
  };

  const linkedMapOf = (record) => new Map(
    Object.entries(record.linkedByRemoteId || {})
      .filter(([, ids]) => Array.isArray(ids) && ids.length),
  );

  const maySeeTask = (door) => (task) => {
    if (door?.name === 'person') return true;
    if (task.provider === 'todoist' && saved.todoist.private) return false;
    if (task.provider === 'apple-reminders' && saved.appleReminders.private) return false;
    if (task.private) return false;
    const record = task.provider === 'todoist' ? saved.todoist : saved.appleReminders;
    if (store.privacy.isAnyPrivate(record.basisByRemoteId?.[task.remoteId] || [])) return false;
    const items = Array.isArray(task.items) ? task.items : [];
    return items.every((id) => door.getItem(id)) && !store.privacy.isAnyPrivate(items);
  };

  const currentTasks = (door) => {
    const at = now();
    const zone = saved.zone;
    const combined = [
      ...(saved.todoist.connected ? saved.todoist.tasks : []),
      ...(providers.appleReminders.available && saved.appleReminders.connected ? saved.appleReminders.tasks : []),
    ];
    return sortTasks(
      combined
        .filter((task) => task && !task.done)
        .filter(maySeeTask(door))
        .map((task) => enrichTask(task, at, zone)),
    );
  };

  async function readTodoistToken() {
    const availability = await credentials.availability();
    if (!availability.available) {
      throw new CounterphaseError(availability.reason || 'Credential storage is unavailable on this computer.', 'conflict');
    }
    const stored = await credentials.get(TODOIST_CREDENTIAL_KEY);
    return unbindTodoistSecret(stored);
  }

  async function refreshTodoist({ force = false, zone } = {}) {
    if (zone) saved.zone = readZone(zone);
    if (!saved.todoist.connected) return { refreshed: false, tasks: [] };
    const at = now();
    if (!force && saved.todoist.lastRefreshAt && at - saved.todoist.lastRefreshAt < refreshTtlMs) {
      return { refreshed: false, cached: true, tasks: currentTasks(ctx.doors.person) };
    }
    if (refreshingTodoist) return refreshingTodoist;
    const mine = saved.todoist;
    const before = writes;
    const run = (async () => {
      try {
        const token = await readTodoistToken();
        if (!token) {
          saved.todoist.error = 'Todoist token is missing from the credential store. Reconnect in Settings.';
          await persist();
          return { refreshed: false, error: saved.todoist.error };
        }
        const projects = await providers.todoist.fetchProjects({ token });
        const tasks = await providers.todoist.fetchTasks({
          token,
          projects,
          nowMs: now(),
          zone: saved.zone,
          isPrivate: saved.todoist.private,
          privateRemoteIds: new Set(saved.todoist.privateRemoteIds),
          linkedByRemoteId: linkedMapOf(saved.todoist),
        });
        // Disconnected meanwhile: what this answer has is not wanted any more.
        if (isStopped || saved.todoist !== mine || writes !== before) return { refreshed: false };
        saved.todoist.projects = projects;
        saved.todoist.tasks = tasks;
        saved.todoist.lastRefreshAt = now();
        saved.todoist.error = '';
        await persist();
        return { refreshed: true, tasks: currentTasks(ctx.doors.person), projects };
      } catch (err) {
        if (saved.todoist !== mine) return { refreshed: false };
        const message = err instanceof TodoistError || err instanceof CounterphaseError
          ? err.message
          : 'Could not refresh Todoist right now.';
        saved.todoist.error = message;
        await persist();
        return { refreshed: false, error: message };
      } finally {
        if (refreshingTodoist === run) refreshingTodoist = null;
      }
    })();
    refreshingTodoist = run;
    return run;
  }

  async function refreshAppleReminders({ force = false, zone } = {}) {
    if (zone) saved.zone = readZone(zone);
    if (!providers.appleReminders.available || !saved.appleReminders.connected) return { refreshed: false, tasks: [] };
    const at = now();
    if (!force && saved.appleReminders.lastRefreshAt && at - saved.appleReminders.lastRefreshAt < refreshTtlMs) {
      return { refreshed: false, cached: true, tasks: currentTasks(ctx.doors.person) };
    }
    if (refreshingApple) return refreshingApple;
    const mine = saved.appleReminders;
    const before = writes;
    const run = (async () => {
      try {
        const { lists, tasks } = await providers.appleReminders.fetchTasks({
          nowMs: now(),
          zone: saved.zone,
          isPrivate: saved.appleReminders.private,
          privateRemoteIds: new Set(saved.appleReminders.privateRemoteIds),
          linkedByRemoteId: linkedMapOf(saved.appleReminders),
        });
        if (isStopped || saved.appleReminders !== mine || writes !== before) return { refreshed: false };
        saved.appleReminders.lists = lists;
        saved.appleReminders.tasks = tasks;
        saved.appleReminders.lastRefreshAt = now();
        saved.appleReminders.state = 'connected';
        saved.appleReminders.error = '';
        await persist();
        return { refreshed: true, tasks: currentTasks(ctx.doors.person), lists };
      } catch (err) {
        if (saved.appleReminders !== mine) return { refreshed: false };
        if (err instanceof AppleRemindersError && err.kind === 'not_authorized') {
          saved.appleReminders.connected = false;
          saved.appleReminders.state = err.state === 'restricted' ? 'restricted' : err.state === 'not-asked' ? 'not-asked' : 'denied';
          saved.appleReminders.tasks = [];
          saved.appleReminders.error = err.message;
          await persist();
          return { refreshed: false, error: err.message };
        }
        const message = err instanceof AppleRemindersError || err instanceof CounterphaseError
          ? err.message
          : 'Could not refresh Apple Reminders right now.';
        saved.appleReminders.error = message;
        await persist();
        return { refreshed: false, error: message };
      } finally {
        if (refreshingApple === run) refreshingApple = null;
      }
    })();
    refreshingApple = run;
    return run;
  }

  function appleStateSummary() {
    const { platform, supported, available } = providers.appleReminders;
    if (!supported) {
      return {
        platform,
        supported: false,
        available: false,
        connected: false,
        state: 'unsupported',
        private: false,
        lastRefreshAt: null,
        lists: [],
        error: '',
        note: APPLE_REMINDERS_MESSAGES.unsupported,
      };
    }
    if (!available) {
      return {
        platform,
        supported: true,
        available: false,
        connected: false,
        state: 'helper-missing',
        private: false,
        lastRefreshAt: null,
        lists: [],
        error: '',
        note: '',
      };
    }
    const state = saved.appleReminders.connected ? 'connected' : saved.appleReminders.state;
    const noteByState = {
      'not-asked': APPLE_REMINDERS_MESSAGES.notAsked,
      waiting: APPLE_REMINDERS_MESSAGES.waiting,
      denied: APPLE_REMINDERS_MESSAGES.denied,
      restricted: APPLE_REMINDERS_MESSAGES.restricted,
      connected: 'Connected to Apple Reminders on this Mac.',
    };
    return {
      platform,
      supported: true,
      available: true,
      connected: saved.appleReminders.connected,
      state,
      private: saved.appleReminders.private,
      lastRefreshAt: saved.appleReminders.lastRefreshAt || null,
      lists: saved.appleReminders.lists,
      error: saved.appleReminders.error || '',
      note: noteByState[state] || APPLE_REMINDERS_MESSAGES.notAsked,
    };
  }

  const isConnected = (providerId) => providerId === 'counterphase'
    || (providerId === 'todoist' && saved.todoist.connected)
    || (providerId === 'apple-reminders' && providers.appleReminders.available && saved.appleReminders.connected);

  /** Where a new reminder goes: what the person chose while it is connected, otherwise a connected app. */
  function destination() {
    const chosen = saved.newIn.provider;
    const provider = chosen && isConnected(chosen) ? chosen : ['apple-reminders', 'todoist'].find(isConnected) || 'counterphase';
    const lists = provider === 'todoist' ? saved.todoist.projects : provider === 'apple-reminders' ? saved.appleReminders.lists : [];
    const picked = (chosen === provider && lists.find(({ id }) => id === saved.newIn.listId)) || lists.find((one) => one.isInbox) || null;
    const list = picked?.name || (provider === 'todoist' ? 'Inbox' : provider === 'apple-reminders' ? 'Default list' : '');
    return { provider, label: APP_NAMES[provider], listId: picked?.id || '', list, isChosen: chosen === provider };
  }

  // ---- Changing a task where it lives ------------------------------------------------------------

  async function connectionFor(providerId) {
    if (!isConnected(providerId)) throw new CounterphaseError(`${APP_NAMES[providerId]} is not connected.`, 'conflict');
    if (providerId === 'apple-reminders') return { api: providers.appleReminders, auth: {} };
    const token = await readTodoistToken();
    if (!token) throw new CounterphaseError('Todoist token is missing. Reconnect in Settings.', 'conflict');
    return { api: providers.todoist, auth: { token } };
  }
  const recordOf = (providerId) => (providerId === 'apple-reminders' ? saved.appleReminders : saved.todoist);
  const findTask = (id) => [...saved.todoist.tasks, ...saved.appleReminders.tasks].find((one) => one.id === id);
  function wantedTask(id) {
    const task = findTask(typeof id === 'string' ? id.trim() : '');
    if (!task) throw new CounterphaseError('That task is no longer in your list.', 'not_found');
    return task;
  }
  const dropTask = (task) => {
    writes += 1;
    const record = recordOf(task.provider);
    record.tasks = record.tasks.filter((one) => one.id !== task.id);
  };
  const isNear = (task) => !task.dueDay || task.dueDay <= addDaysIso(dayAt(now(), saved.zone), AHEAD_DAYS);
  const putTask = (task) => {
    dropTask(task);
    const record = recordOf(task.provider);
    if (isNear(task)) record.tasks = sortTasks([...record.tasks, task]);
  };

  /** Writes `fields` to the app, then to the list here. Returns the task as it is now. */
  async function writeChange(task, fields) {
    const { api, auth } = await connectionFor(task.provider);
    await api.updateTask({ ...auth, remoteId: task.remoteId, ...fields, ...(fields.dueDay !== undefined ? { zone: saved.zone } : {}) });
    const next = { ...task, ...(fields.title !== undefined ? { title: cleanTaskTitle(fields.title) } : {}), ...(fields.note !== undefined ? { note: cleanTaskNote(fields.note) } : {}) };
    if (fields.dueDay !== undefined) {
      next.dueDay = fields.dueDay;
      next.dueTime = fields.dueDay ? fields.dueTime || null : null;
      next.dueAt = next.dueTime ? namedZone(saved.zone || 'UTC').toUtc(Date.parse(`${next.dueDay}T${next.dueTime}:00Z`)) : null;
    }
    const enriched = enrichTask(next, now(), saved.zone);
    putTask(enriched);
    await persist();
    return enriched;
  }

  /** @returns The fields of a change, checked. Only what is given changes. */
  function readChange(body, task) {
    const fields = {};
    if (body?.title !== undefined) {
      fields.title = cleanTaskTitle(body.title);
      if (!fields.title) throw invalid('Give the task a title.');
    }
    if (body?.note !== undefined) fields.note = cleanTaskNote(body.note);
    if (body?.dueDay !== undefined) {
      const dueDay = body.dueDay ? validDay(body.dueDay) : null;
      const dueTime = body.dueTime || null;
      if ((body.dueDay && !dueDay) || (dueTime && (!dueDay || !TIME_RE.test(dueTime)))) throw invalid('Choose a valid date and time, or leave them blank.');
      if (dueDay !== task.dueDay || dueTime !== task.dueTime) {
        if (task.recurring) throw new CounterphaseError(`This one repeats. Change its date in ${APP_NAMES[task.provider]}, so that it keeps repeating.`, 'conflict');
        Object.assign(fields, { dueDay, dueTime });
      }
    }
    return fields;
  }

  function statusFor(door) {
    if (door?.name !== 'person') return undefined;
    pruneProposals();
    return {
      tasks: currentTasks(door),
      proposals: saved.proposals.map(({ id, at, by, title, dueDay, project, note }) => ({
        id, at, by, title, ...(dueDay ? { dueDay } : {}), ...(project ? { project } : {}), ...(note ? { note } : {}),
      })),
      todoist: {
        connected: saved.todoist.connected,
        firstName: saved.todoist.firstName,
        private: saved.todoist.private,
        lastRefreshAt: saved.todoist.lastRefreshAt || null,
        projects: saved.todoist.projects,
        error: saved.todoist.error || '',
        openUrl: providers.todoist.openUrl,
        keyProblem,
      },
      appleReminders: appleStateSummary(),
      newIn: destination(),
    };
  }

  async function mapProviderError(fn) {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof CounterphaseError) throw err;
      if (err instanceof TodoistError) {
        if (err.uncertain) {
          return { status: 503, body: { ok: false, code: 'uncertain', uncertain: true, message: err.message } };
        }
        const status = err.kind === 'invalid' ? 400 : err.kind === 'auth' ? 401 : err.kind === 'rate_limit' ? 429 : err.kind === 'not_found' ? 404 : 502;
        return { status, body: { ok: false, code: err.kind, message: err.message } };
      }
      if (err instanceof AppleRemindersError) {
        const status = err.kind === 'invalid' ? 400
          : err.kind === 'not_authorized' ? 403
            : err.kind === 'not_found' ? 404
              : err.kind === 'timeout' ? 504
                : 503;
        return { status, body: { ok: false, code: err.kind, state: err.state || undefined, message: err.message } };
      }
      throw new CounterphaseError('Could not complete the task app request.', 'unavailable');
    }
  }

  return {
    routes: [
      {
        method: 'GET',
        path: '/api/task-apps/status',
        door: 'person',
        async handle({ door }) {
          const availability = await credentials.availability();
          return {
            body: {
              ok: true,
              ...statusFor(door),
              keyProblem: availability.available ? '' : (availability.reason || 'Credential storage is unavailable.'),
            },
          };
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/todoist/test',
        door: 'person',
        async handle({ body }) {
          return mapProviderError(async () => {
            const pasted = typeof body?.token === 'string' && body.token.trim() ? body.token.trim() : '';
            const token = pasted ? unbindTodoistSecret(bindTodoistSecret(pasted)) : await readTodoistToken();
            if (!token) throw invalid('Paste your Todoist token first.');
            const { firstName } = await providers.todoist.testConnection({ token });
            return { body: { ok: true, firstName } };
          });
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/todoist/connect',
        door: 'person',
        async handle({ body }) {
          return mapProviderError(async () => {
            const availability = await credentials.availability();
            if (!availability.available) {
              throw new CounterphaseError(availability.reason || 'Credential storage is unavailable on this computer.', 'conflict');
            }
            const bound = bindTodoistSecret(body?.token);
            const token = unbindTodoistSecret(bound);
            const { firstName } = await providers.todoist.testConnection({ token });
            await credentials.set(TODOIST_CREDENTIAL_KEY, bound);
            if (body?.zone) saved.zone = readZone(body.zone);
            saved.todoist.connected = true;
            saved.todoist.firstName = firstName;
            saved.todoist.private = Boolean(body?.private);
            saved.todoist.error = '';
            saved.todoist.lastRefreshAt = 0;
            await persist();
            const refreshed = await refreshTodoist({ force: true, zone: body?.zone });
            return {
              body: {
                ok: true,
                firstName,
                connected: true,
                projects: saved.todoist.projects,
                tasks: currentTasks(ctx.doors.person),
                ...(refreshed.error ? { warning: refreshed.error } : {}),
              },
            };
          });
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/todoist/disconnect',
        door: 'person',
        async handle({ body }) {
          // If the token cannot be taken away, it stays connected and the page says so.
          await credentials.remove(TODOIST_CREDENTIAL_KEY);
          refreshingTodoist = null;
          saved.todoist = {
            connected: false,
            firstName: '',
            private: false,
            lastRefreshAt: 0,
            projects: [],
            tasks: [],
            privateRemoteIds: [],
            linkedByRemoteId: {},
            basisByRemoteId: {},
            error: '',
          };
          if (saved.newIn.provider === 'todoist') saved.newIn = { provider: '', listId: '' };
          dropProposals();
          await persist();
          if (body?.fromBackups === true) await store.eraseTaskApp('todoist');
          return { body: { ok: true, connected: false } };
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/apple-reminders/connect',
        door: 'person',
        async handle({ body }) {
          return mapProviderError(async () => {
            if (!providers.appleReminders.supported) {
              throw new CounterphaseError(APPLE_REMINDERS_MESSAGES.unsupported, 'conflict');
            }
            if (!providers.appleReminders.available) {
              throw new CounterphaseError('Counterphase Reminders helper is not available in this build.', 'conflict');
            }
            if (body?.zone) saved.zone = readZone(body.zone);
            saved.appleReminders.state = 'waiting';
            saved.appleReminders.error = '';
            await persist();
            try {
              const { state: authState } = await providers.appleReminders.requestAccess();
              if (authState === 'authorized') {
                saved.appleReminders.connected = true;
                saved.appleReminders.state = 'connected';
                if (typeof body?.private === 'boolean') saved.appleReminders.private = body.private;
                saved.appleReminders.error = '';
                saved.appleReminders.lastRefreshAt = 0;
                await persist();
                const refreshed = await refreshAppleReminders({ force: true, zone: body?.zone });
                return {
                  body: {
                    ok: true,
                    connected: true,
                    state: 'connected',
                    lists: saved.appleReminders.lists,
                    tasks: currentTasks(ctx.doors.person),
                    ...(refreshed.error ? { warning: refreshed.error } : {}),
                  },
                };
              }
              saved.appleReminders.connected = false;
              saved.appleReminders.state = authState === 'restricted' ? 'restricted' : authState === 'denied' ? 'denied' : 'not-asked';
              saved.appleReminders.error = authState === 'denied'
                ? APPLE_REMINDERS_MESSAGES.denied
                : authState === 'restricted'
                  ? APPLE_REMINDERS_MESSAGES.restricted
                  : '';
              await persist();
              return {
                body: {
                  ok: true,
                  connected: false,
                  state: saved.appleReminders.state,
                  message: saved.appleReminders.error || APPLE_REMINDERS_MESSAGES.notAsked,
                },
              };
            } catch (err) {
              saved.appleReminders.connected = false;
              saved.appleReminders.state = 'not-asked';
              saved.appleReminders.error = err instanceof AppleRemindersError ? err.message : 'Could not connect to Apple Reminders.';
              await persist();
              throw err;
            }
          });
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/apple-reminders/disconnect',
        door: 'person',
        async handle({ body }) {
          refreshingApple = null;
          saved.appleReminders = {
            connected: false,
            state: 'not-asked',
            private: false,
            lastRefreshAt: 0,
            lists: [],
            tasks: [],
            privateRemoteIds: [],
            linkedByRemoteId: {},
            basisByRemoteId: {},
            error: '',
          };
          if (saved.newIn.provider === 'apple-reminders') saved.newIn = { provider: '', listId: '' };
          dropProposals();
          await persist();
          if (body?.fromBackups === true) await store.eraseTaskApp('appleReminders');
          return { body: { ok: true, connected: false, state: 'not-asked' } };
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/settings',
        door: 'person',
        async handle({ body }) {
          const providerId = body?.provider || 'todoist';
          if (providerId !== 'todoist' && providerId !== 'apple-reminders') throw invalid('Unknown task app.');
          if (typeof body?.private !== 'boolean') throw invalid('Choose whether this task app is private.');
          const target = providerId === 'apple-reminders' ? saved.appleReminders : saved.todoist;
          target.private = body.private;
          target.tasks = target.tasks.map((task) => ({
            ...task,
            private: Boolean(body.private || target.privateRemoteIds.includes(task.remoteId)),
          }));
          await persist();
          return { body: { ok: true, provider: providerId, private: target.private } };
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/refresh',
        door: 'person',
        async handle({ body }) {
          const force = Boolean(body?.force);
          const zone = body?.zone;
          const wanted = typeof body?.provider === 'string' ? body.provider : '';
          const results = [];
          if (!wanted || wanted === 'todoist') {
            if (saved.todoist.connected) results.push(await refreshTodoist({ force, zone }));
          }
          if (!wanted || wanted === 'apple-reminders') {
            if (providers.appleReminders.available && saved.appleReminders.connected) {
              results.push(await refreshAppleReminders({ force, zone }));
            }
          }
          const errors = results.map((r) => r.error).filter(Boolean);
          const refreshed = results.some((r) => r.refreshed);
          const cached = results.length > 0 && !refreshed && results.every((r) => r.cached);
          return {
            body: {
              ok: errors.length === 0,
              refreshed,
              ...(cached ? { cached: true } : {}),
              tasks: currentTasks(ctx.doors.person),
              ...(errors.length ? { error: errors[0] } : {}),
            },
          };
        },
      },
      {
        method: 'GET',
        path: '/api/task-apps/list',
        door: 'caller',
        async handle({ door }) {
          const tasks = currentTasks(door).slice(0, AGENT_LIMIT);
          return {
            body: {
              tasks: door.name === 'person' ? tasks : tasks.map(agentTask),
            },
          };
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/complete',
        door: 'person',
        async handle({ body }) {
          return mapProviderError(async () => {
            const task = wantedTask(body?.id);
            const { api, auth } = await connectionFor(task.provider);
            const res = await api.completeTask({ ...auth, remoteId: task.remoteId });
            dropTask(task);
            await persist();
            const recurring = Boolean(res.recurring || task.recurring);
            // A repeating one has moved on to its next time, which opening it again would not take back.
            const undo = recurring ? null : remember(async () => {
              const again = await connectionFor(task.provider);
              await again.api.reopenTask({ ...again.auth, remoteId: task.remoteId });
              putTask(task);
              await persist();
            });
            return { body: { ok: true, id: task.id, recurring, ...(undo ? { undo } : {}) } };
          });
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/change',
        door: 'person',
        async handle({ body }) {
          return mapProviderError(async () => {
            const task = wantedTask(body?.id);
            if (body?.zone) saved.zone = readZone(body.zone);
            const fields = readChange(body, task);
            if (!Object.keys(fields).length) return { body: { ok: true, task } };
            const next = await writeChange(task, fields);
            const back = {
              ...(fields.title !== undefined ? { title: task.title } : {}),
              ...(fields.note !== undefined ? { note: task.note || '' } : {}),
              ...(fields.dueDay !== undefined ? { dueDay: task.dueDay, dueTime: task.dueTime } : {}),
            };
            const undo = remember(async () => { await writeChange(findTask(next.id) || next, back); });
            return { body: { ok: true, task: next, shown: isNear(next), undo } };
          });
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/remove',
        door: 'person',
        async handle({ body }) {
          return mapProviderError(async () => {
            const task = wantedTask(body?.id);
            const { api, auth } = await connectionFor(task.provider);
            await api.removeTask({ ...auth, remoteId: task.remoteId });
            dropTask(task);
            const record = recordOf(task.provider);
            delete record.linkedByRemoteId[task.remoteId];
            delete record.basisByRemoteId[task.remoteId];
            await persist();
            return { body: { ok: true, id: task.id } };
          });
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/undo',
        door: 'person',
        async handle({ body }) {
          return mapProviderError(async () => {
            const step = undos.get(body?.id);
            if (!step) throw new CounterphaseError('That change can no longer be undone.', 'conflict');
            undos.delete(body.id);
            try {
              await step();
            } catch (err) {
              // It can be tried again.
              undos.set(body.id, step);
              throw err;
            }
            return { body: { ok: true } };
          });
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/new-in',
        door: 'person',
        async handle({ body }) {
          const provider = body?.provider;
          if (!Object.hasOwn(APP_NAMES, provider)) throw invalid('Unknown task app.');
          if (!isConnected(provider)) throw new CounterphaseError(`Connect ${APP_NAMES[provider]} in Settings first.`, 'conflict');
          const listId = typeof body?.listId === 'string' ? body.listId : '';
          const lists = provider === 'todoist' ? saved.todoist.projects : provider === 'apple-reminders' ? saved.appleReminders.lists : [];
          if (listId && !lists.some(({ id }) => id === listId)) throw invalid('That list does not exist.');
          saved.newIn = { provider, listId };
          await persist();
          return { body: { ok: true, newIn: destination() } };
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/create',
        door: 'person',
        async handle({ body, door }) {
          return mapProviderError(async () => {
            const requestedProvider = typeof body?.provider === 'string' && body.provider.trim()
              ? body.provider.trim()
              : (saved.todoist.connected ? 'todoist' : (providers.appleReminders.available && saved.appleReminders.connected ? 'apple-reminders' : 'todoist'));
            if (!PROVIDERS.has(requestedProvider)) {
              throw invalid('Unknown task app.');
            }
            if (body?.zone) saved.zone = readZone(body.zone);
            const items = body?.items === undefined ? [] : body.items;
            if (!Array.isArray(items) || !items.every((id) => typeof id === 'string')) {
              throw invalid('That task is linked to an unknown item.');
            }
            if (!items.every((id) => door.getItem(id))) {
              throw new CounterphaseError('That item is no longer there.', 'not_found');
            }
            /** What the words were made from, when Ask wrote them. */
            const basedOn = Array.isArray(body?.basedOn) ? body.basedOn.filter((id) => typeof id === 'string').slice(0, 100) : [];
            const isPrivateItem = store.privacy.isAnyPrivate([...items, ...basedOn])
              || items.some((id) => {
                const one = door.getItem(id);
                return Boolean(one?.private || one?.noAI);
              });

            const dueDay = body?.dueDay || null;
            const dueTime = body?.dueTime || null;
            if (dueTime && (!dueDay || !TIME_RE.test(dueTime))) throw invalid('Choose a valid date and time, or leave them blank.');

            if (!isConnected(requestedProvider)) throw new CounterphaseError(`Connect ${APP_NAMES[requestedProvider]} in Settings first.`, 'conflict');
            const { api, auth } = await connectionFor(requestedProvider);
            const record = recordOf(requestedProvider);
            const created = await api.createTask({
              ...auth,
              title: body?.title,
              note: body?.note || '',
              dueDay,
              dueTime,
              projectId: body?.projectId || '',
              ...(requestedProvider === 'todoist' ? { projects: saved.todoist.projects } : {}),
              nowMs: now(),
              zone: saved.zone,
              isPrivate: Boolean(record.private || isPrivateItem),
              items,
            });
            if (created.remoteId) {
              if (isPrivateItem && !record.privateRemoteIds.includes(created.remoteId)) record.privateRemoteIds.push(created.remoteId);
              if (items.length) record.linkedByRemoteId[created.remoteId] = items;
              if (basedOn.length) record.basisByRemoteId[created.remoteId] = basedOn;
            }
            putTask(created);

            if (typeof body?.proposalId === 'string' && body.proposalId) {
              saved.proposals = saved.proposals.filter((p) => p.id !== body.proposalId);
            }
            await persist();
            const undo = created.remoteId ? remember(async () => {
              const again = await connectionFor(created.provider);
              await again.api.removeTask({ ...again.auth, remoteId: created.remoteId });
              dropTask(created);
              await persist();
            }) : null;
            // A helper built before times keeps the day and drops the time without saying so.
            const warning = dueTime && !created.dueTime ? `Added without the time. ${OUTDATED_HELPER}` : '';
            return { body: { ok: true, task: created, ...(undo ? { undo } : {}), ...(warning ? { warning } : {}) } };
          });
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/propose',
        door: 'none',
        asksPerson: true,
        async handle({ body, by }) {
          const title = cleanTaskTitle(body?.title);
          if (!title) throw invalid('Give the proposed task a title.');
          const dueDay = body?.dueDay ? validDay(body.dueDay) : null;
          if (body?.dueDay && !dueDay) throw invalid('Use a YYYY-MM-DD date for dueDay.');
          const project = typeof body?.project === 'string' ? body.project.replace(/\s+/gu, ' ').trim().slice(0, 80) : '';
          const note = cleanTaskNote(body?.note || '');
          pruneProposals();
          if (saved.proposals.length >= MAX_PROPOSALS) {
            throw new CounterphaseError('There are already five task proposals waiting for the person.', 'conflict');
          }
          const proposal = {
            id: `tp-${crypto.randomBytes(6).toString('hex')}`,
            at: now(),
            by: by || 'agent',
            title,
            ...(dueDay ? { dueDay } : {}),
            ...(project ? { project } : {}),
            ...(note ? { note } : {}),
          };
          saved.proposals.push(proposal);
          await persist();
          return { body: { ok: true, id: proposal.id, waiting: saved.proposals.length } };
        },
      },
      {
        method: 'POST',
        path: '/api/task-apps/propose/answer',
        door: 'person',
        async handle({ body }) {
          const id = typeof body?.id === 'string' ? body.id.trim() : '';
          if (!id) throw invalid('Which proposal?');
          const before = saved.proposals.length;
          saved.proposals = saved.proposals.filter((p) => p.id !== id);
          if (saved.proposals.length !== before) await persist();
          return { body: { ok: true } };
        },
      },
    ],

    status(door) {
      return statusFor(door);
    },

    async stop() {
      isStopped = true;
    },
  };
}
