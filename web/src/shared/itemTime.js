/**
 * When an item is from: the one source of that wording, on every row, tile, card, message and header.
 * Under an hour "12 min ago", today "14:05", yesterday "Yesterday" (with the clock where the row has room), within six
 * days the weekday, older "10 Dec", another year "10 Dec 2025". The page has no 12-hour or locale setting: en-GB, 24 h.
 */
import { escapeHtml } from './html.js';

// The browser's own calendar day, formatted in UTC, so that one formatter serves whatever zone the Mac is in.
const inUtc = (options) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options });
const weekday = inUtc({ weekday: 'long' });
const dayMonth = inUtc({ day: 'numeric', month: 'short' });
const dayMonthYear = inUtc({ day: 'numeric', month: 'short', year: 'numeric' });
const longMonth = inUtc({ month: 'long' });
const two = (value) => String(value).padStart(2, '0');
const clockOf = (date) => `${two(date.getHours())}:${two(date.getMinutes())}`;
const MINUTE = 60_000;

const dateOf = (at) => {
  if (!Number.isFinite(at)) return null;
  const date = new Date(at);
  return Number.isFinite(date.getTime()) && Number.isFinite(new Date(0).setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate())) ? date : null;
};
const calendarDay = (date) => new Date(0).setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate());

/** The day in words and, separately, the clock that goes with it where there is room. */
function parts(at, now) {
  const date = dateOf(at);
  if (!date) return null;
  const today = new Date(now);
  const elapsed = today.getTime() - at;
  const clock = clockOf(date);
  if (elapsed >= 0 && elapsed < 60 * MINUTE) return { day: elapsed < MINUTE ? 'Just now' : `${Math.floor(elapsed / MINUTE)} min ago`, clock: '', isYesterday: false };
  const days = Math.round((calendarDay(today) - calendarDay(date)) / 86_400_000);
  if (days === 0) return { day: clock, clock: '', isYesterday: false };
  if (days === 1) return { day: 'Yesterday', clock, isYesterday: true };
  const format = days > 1 && days < 7 ? weekday : date.getFullYear() === today.getFullYear() ? dayMonth : dayMonthYear;
  return { day: format.format(calendarDay(date)), clock, isYesterday: false };
}

/**
 * The words alone, for a sentence.
 * @param {number} at
 * @param {number | Date} [now]
 * @param {'short' | 'wide' | 'long' | 'full'} [form]   wide: yesterday with its clock; long: every day with its clock
 */
export function timeWords(at, now = Date.now(), form = 'short') {
  if (form === 'full') return fullTime(at, now);
  const words = parts(at, now);
  if (!words) return '';
  if (form === 'long' && words.clock) return `${words.day}, ${words.clock}`;
  return form === 'wide' && words.isYesterday ? `${words.day} ${words.clock}` : words.day;
}

/** `Tuesday 22 December, 14:05`, with the year when it is not this one. */
export function fullTime(at, now = Date.now()) {
  const date = dateOf(at);
  if (!date) return '';
  const day = calendarDay(date);
  const year = date.getFullYear() === new Date(now).getFullYear() ? '' : ` ${date.getFullYear()}`;
  return `${weekday.format(day)} ${date.getDate()} ${longMonth.format(day)}${year}, ${clockOf(date)}`;
}

/** Inside the element: the clock of yesterday is its own span, which a narrow page leaves out (shared/itemTime.css). */
function inner(at, now, form) {
  const words = form === 'wide' && parts(at, now);
  return words && words.isYesterday ? `${words.day}<span class="tm-at"> ${words.clock}</span>` : escapeHtml(timeWords(at, now, form));
}

/** The element every item shows. `data-tm` is its form: the shared tick keeps the words true. */
export function renderTime(at, { form = 'short', className = '', now = Date.now() } = {}) {
  const date = dateOf(at);
  if (!date) return '';
  const full = escapeHtml(fullTime(at, now));
  return `<time${className ? ` class="${className}"` : ''} datetime="${date.toISOString()}" title="${full}" aria-label="${full}" data-tm="${form}">${inner(at, now, form)}</time>`;
}

/** What a design's `age` may be: a time (or `{ at, form, isLatest }`), or words of its own such as "Back tomorrow". */
export function when(value, form = 'short') {
  if (typeof value === 'number') return renderTime(value, { form });
  if (value && typeof value === 'object') return `${value.isLatest ? '<span class="nw-latest">Latest</span>' : ''}${renderTime(value.at, { form: value.form || form })}`;
  return escapeHtml(value || '');
}

/** Puts every time on the page right again. Writes only where the words changed. */
export function tickTimes(root, now = Date.now()) {
  for (const node of root.querySelectorAll('time[data-tm]')) {
    const at = Date.parse(node.getAttribute('datetime'));
    const form = node.getAttribute('data-tm');
    if (!Number.isFinite(at) || node.textContent === timeWords(at, now, form)) continue;
    node.innerHTML = inner(at, now, form);
  }
}
