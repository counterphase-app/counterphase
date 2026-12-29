/**
 * Todoist unified API v1 provider (https://api.todoist.com/api/v1).
 *
 * Security & network rules:
 * - Token stored ONLY in the OS credential store, bound to `https://api.todoist.com`.
 * - Token sent ONLY in `Authorization: Bearer <token>`, never in URLs, logs, or error text.
 * - All requests go through `safeFetch` to `https://api.todoist.com` only, with `maxRedirects: 0`.
 * - Pagination capped at 2 pages (200 items/page).
 * - Every change (add, complete, reopen, edit, delete) is sent once and NEVER retried automatically (Todoist v1 has no
 *   idempotency key).
 */
import { safeFetch } from '../../../safe-fetch.mjs';
import { namedZone } from '../../calendar/time-zones.mjs';
import { cleanTaskNote, cleanTaskTitle, dayAt, enrichTask, sortTasks, timeAt, validDay } from '../model.mjs';

export const TODOIST_ORIGIN = 'https://api.todoist.com';
export const TODOIST_OPEN_URL = 'https://app.todoist.com/app/today';
export const TODOIST_CREDENTIAL_KEY = 'todoist';
export const TODOIST_DUE_QUERY = 'today | overdue | 7 days';
export const MAX_PAGES = 2;
export const PAGE_LIMIT = 200;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const TOKEN_RE = /^[\x21-\x7e]{8,400}$/;
const TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
/** Connection never reached Todoist: safe to report as not sent. Anything else may have been received. */
const NEVER_SENT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH']);

export class TodoistError extends Error {
  /** @param {'auth' | 'rate_limit' | 'redirect' | 'network' | 'uncertain' | 'server' | 'invalid' | 'not_found'} kind @param {string} message @param {{ status?: number, uncertain?: boolean }} [extra] */
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'TodoistError';
    this.kind = kind;
    this.status = extra.status ?? null;
    this.uncertain = Boolean(extra.uncertain);
  }
}

export const validTodoistId = (id) => typeof id === 'string' && TASK_ID_RE.test(id);

/** Validates a pasted Todoist personal token and binds it to `https://api.todoist.com` for credential storage. */
export function bindTodoistSecret(rawToken) {
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!TOKEN_RE.test(token)) {
    throw new TodoistError('invalid', 'That does not look like a Todoist API token. Paste your personal token from Todoist settings.');
  }
  return `${TODOIST_ORIGIN}|${token}`;
}

/** Reads back a stored secret only when it is bound to `https://api.todoist.com`. */
export function unbindTodoistSecret(stored) {
  if (typeof stored !== 'string') return null;
  const prefix = `${TODOIST_ORIGIN}|`;
  if (!stored.startsWith(prefix)) return null;
  const token = stored.slice(prefix.length);
  return TOKEN_RE.test(token) ? token : null;
}

/** First name only from Todoist's `full_name` field (never email or surname). */
export function firstNameOf(fullName) {
  const clean = String(fullName || '').replace(/\s+/gu, ' ').trim();
  return clean ? clean.split(' ')[0].slice(0, 60) : '';
}

/** Removes any accidental token appearance from error text before logging or returning. */
export function scrubToken(text, token) {
  const str = String(text || '');
  return token && str.includes(token) ? str.split(token).join('[redacted]') : str;
}

/** Strict RFC 3986 percent-encoding (spaces as %20, pipes as %7C). */
function encodeQueryParam(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * The due fields of a request. A day alone stays a day. A time is meant on the clock of the person and sent in UTC.
 * `dueDay: null` takes the date away.
 */
export function todoistDue({ dueDay, dueTime, zone }) {
  if (!dueDay) return { due_string: 'no date' };
  const day = validDay(dueDay);
  if (!day || (dueTime && !TIME_RE.test(dueTime))) throw new TodoistError('invalid', 'Choose a valid date and time, or leave them blank.');
  if (!dueTime) return { due_date: day };
  const at = namedZone(zone || 'UTC').toUtc(Date.parse(`${day}T${dueTime}:00Z`));
  return { due_datetime: new Date(at).toISOString().replace('.000Z', 'Z') };
}

/** Maps a Todoist v1 task object to the common ExternalTask shape. */
export function mapTodoistTask(raw, projectNames, { nowMs = Date.now(), zone, isPrivate = false, items } = {}) {
  const id = String(raw?.id || '').trim();
  if (!validTodoistId(id)) return null;
  const title = cleanTaskTitle(raw?.content || '');
  if (!title) return null;
  const note = cleanTaskNote(raw?.description || '');
  const dueObj = raw?.due && typeof raw.due === 'object' ? raw.due : null;
  const rawDateText = typeof dueObj?.datetime === 'string' && dueObj.datetime
    ? dueObj.datetime
    : typeof dueObj?.date === 'string'
      ? dueObj.date
      : '';

  let dueDay = validDay(rawDateText.slice(0, 10));
  let dueTime = null;
  let dueAt = null;
  if (rawDateText.length > 10 && rawDateText.includes('T')) {
    if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(rawDateText)) {
      const parsed = Date.parse(rawDateText);
      if (Number.isFinite(parsed)) {
        dueAt = parsed;
        dueDay = dayAt(parsed, zone);
        dueTime = timeAt(parsed, zone);
      }
    } else {
      const hhmm = rawDateText.slice(11, 16);
      if (/^\d{2}:\d{2}$/.test(hhmm)) dueTime = hhmm;
    }
  }
  const projectId = typeof raw?.project_id === 'string' ? raw.project_id : '';
  const project = projectId ? (projectNames.get(projectId) || '') : '';
  return enrichTask({
    id: `todoist:${id}`,
    provider: 'todoist',
    providerLabel: 'Todoist',
    accountId: 'todoist',
    remoteId: id,
    title,
    ...(note ? { note } : {}),
    dueDay,
    dueTime,
    dueAt,
    recurring: Boolean(dueObj?.is_recurring),
    project,
    projectId,
    done: Boolean(raw?.checked),
    url: TODOIST_OPEN_URL,
    private: Boolean(isPrivate),
    ...(Array.isArray(items) && items.length ? { items } : {}),
  }, nowMs, zone);
}

/**
 * @param {{
 *   fetchFn?: typeof safeFetch,
 *   origin?: string,
 *   httpsOnly?: boolean,
 *   timeoutMs?: number,
 * }} [options]
 */
export function createTodoistProvider({
  fetchFn = safeFetch,
  origin = TODOIST_ORIGIN,
  httpsOnly = true,
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  const expectedOrigin = new URL(origin).origin;

  /** `ifDropped` says what may have happened to a change when the connection went away before the answer. */
  async function request(pathname, { method = 'GET', query = [], json, token, signal, ifDropped = '' } = {}) {
    if (!token || !TOKEN_RE.test(token)) {
      throw new TodoistError('auth', 'Todoist is not connected. Add your token in Settings.');
    }
    const qs = query.length
      ? `?${query.map(([k, v]) => `${encodeQueryParam(k)}=${encodeQueryParam(v)}`).join('&')}`
      : '';
    const url = `${expectedOrigin}/api/v1/${pathname.replace(/^\/+/, '')}${qs}`;
    if (new URL(url).origin !== expectedOrigin) {
      throw new TodoistError('redirect', 'Refused to send Todoist credentials to another origin.');
    }

    let response;
    try {
      response = await fetchFn(url, {
        method,
        ...(json !== undefined ? { json } : {}),
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        maxRedirects: 0,
        httpsOnly,
        timeoutMs,
        maxBytes: MAX_RESPONSE_BYTES,
        signal,
      });
    } catch (err) {
      const code = err?.code;
      const cause = err?.details?.cause;
      if (code === 'redirects') {
        throw new TodoistError('redirect', 'Todoist redirected away from api.todoist.com, so Counterphase stopped.');
      }
      if (ifDropped && (code === 'timeout' || (code === 'unreachable' && !NEVER_SENT.has(cause)))) {
        throw new TodoistError('uncertain', ifDropped, { uncertain: true });
      }
      if (code === 'timeout') {
        throw new TodoistError('network', 'Todoist took too long to answer. Try again in a moment.');
      }
      throw new TodoistError('network', scrubToken('Todoist could not be reached. Check your connection and try again.', token));
    }

    const status = response?.status || 0;
    if (status >= 300 && status < 400) {
      throw new TodoistError('redirect', 'Todoist redirected away from api.todoist.com, so Counterphase stopped.', { status });
    }
    if (status === 401 || status === 403) {
      throw new TodoistError('auth', 'Todoist did not accept that token. Check it in Settings.', { status });
    }
    if (status === 429) {
      throw new TodoistError('rate_limit', 'Todoist asked Counterphase to slow down. Try again later.', { status });
    }
    if (status === 404 && method !== 'GET') {
      throw new TodoistError('not_found', 'That task is no longer in Todoist.', { status });
    }
    if (status === 204) return null;
    if (status < 200 || status >= 300) {
      throw new TodoistError('server', 'Todoist could not complete that request.', { status });
    }
    const rawText = Buffer.isBuffer(response.body) ? response.body.toString('utf8') : String(response.body || '');
    if (!rawText.trim()) return null;
    try {
      return JSON.parse(rawText);
    } catch {
      throw new TodoistError('server', 'Todoist sent an answer Counterphase could not read.', { status });
    }
  }

  return {
    id: 'todoist',
    label: 'Todoist',
    origin: expectedOrigin,
    openUrl: TODOIST_OPEN_URL,

    /** Verifies token with GET /api/v1/user and returns first name only. */
    async testConnection({ token, signal }) {
      const data = await request('user', { method: 'GET', token, signal });
      return { firstName: firstNameOf(data?.full_name) };
    },

    /** Reads projects (at most 2 pages of 200). */
    async fetchProjects({ token, signal }) {
      const projects = [];
      let cursor = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const query = [['limit', String(PAGE_LIMIT)], ...(cursor ? [['cursor', cursor]] : [])];
        const data = await request('projects', { method: 'GET', query, token, signal });
        const rows = Array.isArray(data?.results) ? data.results : [];
        for (const row of rows) {
          const id = String(row?.id || '').trim();
          const name = String(row?.name || '').replace(/\s+/gu, ' ').trim().slice(0, 80);
          if (id && name) projects.push({ id, name, isInbox: Boolean(row?.inbox_project) });
        }
        cursor = typeof data?.next_cursor === 'string' && data.next_cursor ? data.next_cursor : null;
        if (!cursor) break;
      }
      return projects;
    },

    /** Reads today, overdue and next 7 days tasks (at most 2 pages of 200). */
    async fetchTasks({ token, projects = [], nowMs = Date.now(), zone, isPrivate = false, privateRemoteIds = new Set(), linkedByRemoteId = new Map(), signal }) {
      const projectNames = new Map(projects.filter((p) => !p.isInbox).map((p) => [p.id, p.name]));
      const tasks = [];
      const seen = new Set();
      let cursor = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const query = [
          ['query', TODOIST_DUE_QUERY],
          ['limit', String(PAGE_LIMIT)],
          ...(cursor ? [['cursor', cursor]] : []),
        ];
        const data = await request('tasks/filter', { method: 'GET', query, token, signal });
        const rows = Array.isArray(data?.results) ? data.results : [];
        for (const row of rows) {
          if (row?.checked) continue;
          const remoteId = String(row?.id || '').trim();
          if (!remoteId || seen.has(remoteId)) continue;
          seen.add(remoteId);
          const mapped = mapTodoistTask(row, projectNames, {
            nowMs,
            zone,
            isPrivate: Boolean(isPrivate || privateRemoteIds.has(remoteId)),
            items: linkedByRemoteId.get(remoteId),
          });
          if (mapped) tasks.push(mapped);
        }
        cursor = typeof data?.next_cursor === 'string' && data.next_cursor ? data.next_cursor : null;
        if (!cursor) break;
      }
      return sortTasks(tasks);
    },

    /** Completes a task once (POST /api/v1/tasks/{id}/close). Never retried. */
    async completeTask({ token, remoteId, signal }) {
      if (!validTodoistId(remoteId)) {
        throw new TodoistError('invalid', 'That task id is not valid.');
      }
      await request(`tasks/${remoteId}/close`, { method: 'POST', token, signal });
      return { ok: true };
    },

    /** Takes a completion back (POST /api/v1/tasks/{id}/reopen). */
    async reopenTask({ token, remoteId, signal }) {
      if (!validTodoistId(remoteId)) throw new TodoistError('invalid', 'That task id is not valid.');
      await request(`tasks/${remoteId}/reopen`, { method: 'POST', token, signal, ifDropped: 'The connection dropped. Check Todoist: the task may be open again.' });
      return { ok: true };
    },

    /** Changes only what is given (POST /api/v1/tasks/{id}). `dueDay: null` takes the date away. */
    async updateTask({ token, remoteId, title, note, dueDay, dueTime, zone, signal }) {
      if (!validTodoistId(remoteId)) throw new TodoistError('invalid', 'That task id is not valid.');
      const payload = {};
      if (title !== undefined) {
        payload.content = cleanTaskTitle(title);
        if (!payload.content) throw new TodoistError('invalid', 'Give the task a title.');
      }
      if (note !== undefined) payload.description = cleanTaskNote(note);
      if (dueDay !== undefined) Object.assign(payload, todoistDue({ dueDay, dueTime, zone }));
      await request(`tasks/${remoteId}`, { method: 'POST', json: JSON.stringify(payload), token, signal, ifDropped: 'The connection dropped. Check Todoist: the task may have been changed.' });
      return { ok: true };
    },

    /** Deletes a task for good (DELETE /api/v1/tasks/{id}). */
    async removeTask({ token, remoteId, signal }) {
      if (!validTodoistId(remoteId)) throw new TodoistError('invalid', 'That task id is not valid.');
      await request(`tasks/${remoteId}`, { method: 'DELETE', token, signal, ifDropped: 'The connection dropped. Check Todoist: the task may have been deleted.' });
      return { ok: true };
    },

    /** Creates a task once (POST /api/v1/tasks). Never retried; dropped connection reports uncertain state. */
    async createTask({ token, title, note = '', dueDay = null, dueTime = null, projectId = '', projects = [], nowMs = Date.now(), zone, isPrivate = false, items = [], signal }) {
      const cleanTitle = cleanTaskTitle(title);
      if (!cleanTitle) {
        throw new TodoistError('invalid', 'Give the task a title before adding it.');
      }
      const cleanNote = cleanTaskNote(note);
      const validDue = dueDay ? validDay(dueDay) : null;
      if (dueDay && !validDue) {
        throw new TodoistError('invalid', 'Choose a valid due date, or leave it blank.');
      }
      const payload = {
        content: cleanTitle,
        ...(cleanNote ? { description: cleanNote } : {}),
        ...(projectId && validTodoistId(projectId) ? { project_id: projectId } : {}),
        ...(validDue ? todoistDue({ dueDay: validDue, dueTime, zone }) : {}),
      };
      const created = await request('tasks', {
        method: 'POST',
        json: JSON.stringify(payload),
        token,
        signal,
        ifDropped: 'The connection dropped while adding the task. It may have been added; check Todoist before trying again.',
      });
      const projectNames = new Map(projects.filter((p) => !p.isInbox).map((p) => [p.id, p.name]));
      const mapped = created && mapTodoistTask(created, projectNames, { nowMs, zone, isPrivate, items });
      return mapped || enrichTask({
        id: `todoist:${created?.id || `local-${nowMs}`}`,
        provider: 'todoist',
        providerLabel: 'Todoist',
        accountId: 'todoist',
        remoteId: String(created?.id || ''),
        title: cleanTitle,
        ...(cleanNote ? { note: cleanNote } : {}),
        dueDay: validDue,
        dueTime: validDue ? dueTime || null : null,
        dueAt: null,
        recurring: false,
        project: projectId ? (projectNames.get(projectId) || '') : '',
        projectId: projectId || '',
        done: false,
        url: TODOIST_OPEN_URL,
        private: Boolean(isPrivate),
        ...(items.length ? { items } : {}),
      }, nowMs, zone);
    },
  };
}
