/**
 * Common model for tasks read from outside task apps (Todoist now; Apple Reminders, Google Tasks,
 * Microsoft To Do, TickTick and Things later). Each outside app plugs in as one provider file
 * producing and consuming this shape.
 *
 * @typedef {{
 *   id: string,
 *   provider: string,
 *   providerLabel: string,
 *   accountId: string,
 *   remoteId: string,
 *   title: string,
 *   note?: string,
 *   dueDay: string | null,
 *   dueTime: string | null,
 *   dueAt: number | null,
 *   due?: string,
 *   isToday?: boolean,
 *   isOverdue?: boolean,
 *   recurring: boolean,
 *   project: string,
 *   projectId: string,
 *   done: boolean,
 *   url: string,
 *   private: boolean,
 *   items?: string[],
 * }} ExternalTask
 *
 * @typedef {{
 *   id: string,
 *   name: string,
 *   isInbox?: boolean,
 * }} TaskProject
 */

const DAY_MS = 86_400_000;
const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const REPLY_PREFIX_RE = /^(?:re|fw|fwd|aw|wg|tr|rv)\s*:\s*/i;

export const MAX_TASK_TITLE = 200;
export const MAX_TASK_NOTE = 2000;

/** Local YYYY-MM-DD for a timestamp in `zone`. */
export function dayAt(ms, zone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/** Local HH:MM for a timestamp in `zone`. */
export function timeAt(ms, zone) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone || undefined, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
    const hour = parts.find((p) => p.type === 'hour')?.value || '00';
    const minute = parts.find((p) => p.type === 'minute')?.value || '00';
    return `${hour}:${minute}`;
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}

/** Validates an ISO civil date (YYYY-MM-DD) and returns it or null. */
export function validDay(raw) {
  if (typeof raw !== 'string') return null;
  const match = ISO_DAY_RE.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

export function addDaysIso(day, delta) {
  const base = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(base)) return day;
  return new Date(base + delta * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetweenIso(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** Single-line task title with reply/forward prefixes and surrounding quotes removed. */
export function cleanTaskTitle(raw) {
  let text = String(raw || '').replace(/\s+/gu, ' ').trim();
  while (REPLY_PREFIX_RE.test(text)) text = text.replace(REPLY_PREFIX_RE, '').trim();
  text = text.replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/gu, '').trim();
  if (text.endsWith('.') && !text.endsWith('...')) text = text.slice(0, -1).trim();
  return text.slice(0, MAX_TASK_TITLE);
}

/** Multi-line safe task note trimmed and capped. */
export function cleanTaskNote(raw) {
  return String(raw || '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_TASK_NOTE);
}

/** Formats a plain-English due label relative to `nowMs` in `zone`. */
export function formatTaskDue(task, nowMs = Date.now(), zone) {
  const dueDay = validDay(task?.dueDay);
  if (!dueDay) return '';
  const today = dayAt(nowMs, zone);
  const diff = daysBetweenIso(today, dueDay);
  const clock = typeof task.dueTime === 'string' && /^\d{2}:\d{2}$/.test(task.dueTime) ? task.dueTime : '';
  const dateObj = new Date(`${dueDay}T12:00:00Z`);
  const shortDate = dateObj.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const weekdayDate = dateObj.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  if (diff < 0) {
    return diff === -1 ? 'Overdue · Yesterday' : `Overdue · ${shortDate}`;
  }
  if (diff === 0) return clock ? `Today · ${clock}` : 'Today';
  if (diff === 1) return clock ? `Tomorrow · ${clock}` : 'Tomorrow';
  return clock ? `${weekdayDate} · ${clock}` : weekdayDate;
}

/** Recomputes relative due status (`due`, `isToday`, `isOverdue`) for the current clock. */
export function enrichTask(task, nowMs = Date.now(), zone) {
  const today = dayAt(nowMs, zone);
  const dueDay = validDay(task.dueDay);
  const isToday = Boolean(dueDay && dueDay === today);
  const isOverdue = Boolean(dueDay && !task.done && (dueDay < today || (dueDay === today && Number.isFinite(task.dueAt) && task.dueAt < nowMs)));
  return {
    ...task,
    dueDay,
    isToday,
    isOverdue,
    due: formatTaskDue({ ...task, dueDay }, nowMs, zone),
  };
}

/** Overdue first (oldest first), then today (timed first), then upcoming chronologically, then title. */
export function sortTasks(tasks) {
  return [...tasks].sort((a, b) => {
    const aOver = a.isOverdue ? 0 : 1;
    const bOver = b.isOverdue ? 0 : 1;
    if (aOver !== bOver) return aOver - bOver;
    const aDay = a.dueDay || '9999-99-99';
    const bDay = b.dueDay || '9999-99-99';
    if (aDay !== bDay) return aDay.localeCompare(bDay);
    const aTime = a.dueTime || '99:99';
    const bTime = b.dueTime || '99:99';
    if (aTime !== bTime) return aTime.localeCompare(bTime);
    return (a.title || '').localeCompare(b.title || '');
  });
}

/** Strip person-only linking metadata before returning a task through the agent door. */
export function agentTask(task) {
  const { items: _items, private: _private, ...publicFields } = task;
  return publicFields;
}
