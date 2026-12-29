/** The days ahead: today in full, two days beside it, the rest of the week as slivers, and then weeks and months. */
import { escapeHtml } from '../../shared/html.js';
import { addDays, addMonths, civil, clockOf, daysFrom, firstOfMonth, longDay, named, shortDay, startOfWeek } from './days.js';
import { dayOf, describeFree, entriesOf, freeTime, fromOn, isAnyTime, knowsFree } from './entries.js';
import { renderChip, renderDot, renderWideRow } from './parts.js';
import { seasonMark, seasonRows, seasonWords } from '../../shared/season.js';

const MAX_CHIPS = 7;

export function renderUpcoming(state, { first }) {
  const { day } = state.calendar;
  const now = civil(Date.now());
  const [focus, ...next] = daysFrom(day, 7);
  const isEmpty = (one) => {
    const { any, timed } = dayOf(state, one, now.day);
    return !any.length && !timed.length;
  };
  const tiles = laterTiles(state, addDays(day, 7), first);
  const later = tiles.length ? `<aside class="cal-later" aria-label="Later">${tiles}</aside>` : '';
  // Design, 16 Dec: empty means hidden. When the coming 6 days are empty, it is the day card and one line, with no empty columns.
  if (next.every(isEmpty)) {
    return `
    <div class="cal-run is-clear">
      ${renderFocus(state, focus, now)}
      <p class="cal-none cal-after">${isEmpty(focus) ? CLEAR_WEEK : CLEAR_REST}</p>
      ${later}
    </div>`;
  }
  // A day with something in it is a card; an empty day shrinks to its header (a sliver, a one-line row on a phone).
  const groups = [];
  for (const one of next) {
    if (!isEmpty(one)) groups.push({ day: one });
    else if (groups.at(-1)?.slivers) groups.at(-1).slivers.push(one);
    else groups.push({ slivers: [one] });
  }
  const week = `${renderFocus(state, focus, now)}${groups.map((group) => (group.day
    ? renderNext(state, group.day, now)
    : `<div class="cal-slivers" data-n="${group.slivers.length}">${group.slivers.map((one) => renderSliver(state, one, now)).join('')}</div>`)).join('')}`;
  // As tall as the tallest card, not the window.
  return `
    <div class="cal-run has-after">
      <div class="cal-days">${week}${later}</div>
      ${later ? '' : `<p class="cal-none cal-after">${nothingAfter(addDays(day, 6), now)}</p>`}
    </div>`;
}

/** Comms, 16 Dec 2026. Under a day card that already says “Nothing planned.” */
export const CLEAR_WEEK = 'No events or reminders in the next 7 days.';
/** Comms, 16 Dec 2026. Under a day card that has something in it. */
export const CLEAR_REST = 'No more events or reminders in the next 7 days.';
const nothingAfter = (last, now) => `Nothing planned after ${last === addDays(now.day, 1) ? 'tomorrow' : named(last, { weekday: 'long' })}.`;

/** One day in full, with the free time between. Also the list under the month on a phone. */
export function renderFocus(state, day, now) {
  const { any, timed } = dayOf(state, day, now.day);
  const from = day === now.day ? now.minute : 0;
  const gaps = knowsFree(state) ? freeTime(timed, day, { from }) : [];
  const rows = timed.map((entry, index) => {
    const gap = gaps.find(({ to }) => to === fromOn(entry, day));
    const isFirstAtThisTime = index === 0 || fromOn(timed[index - 1], day) !== fromOn(entry, day);
    return `${gap && isFirstAtThisTime && index ? `<p class="cal-gap">Free until ${clockOf(gap.to)}</p>` : ''}${renderWideRow(state, entry, day)}`;
  });
  const free = knowsFree(state) ? describeFree(timed, any, day, { from }) : '';
  const withoutDay = renderWithoutDay(state, day, now);
  // An empty day card hugs its content and never stretches to the full height.
  const isEmpty = !rows.length && !any.length && !withoutDay;
  return `
    <section class="cal-focus${isEmpty ? ' is-empty' : ''}" aria-labelledby="cal-focus-title" data-key="focus">
      <header><h2 id="cal-focus-title">${shortDay(day, now.day)}</h2>${/^(?:Today|Tomorrow|Yesterday|\w+day)$/.test(shortDay(day, now.day)) ? `<span>${longDay(day)}</span>` : ''}</header>
      ${day < now.day || !free ? '' : `<p class="cal-free">${free}</p>`}
      ${seasonRows(state, day)}
      ${rows.join('')}
      ${any.length ? `<h3>Any time</h3>${any.map((entry) => renderWideRow(state, entry, day)).join('')}` : ''}
      ${!rows.length && !any.length ? '<p class="cal-none">Nothing planned.</p>' : ''}
      ${withoutDay}
    </section>`;
}

function renderWithoutDay(state, day, now) {
  const some = day === now.day ? entriesOf(state).filter((entry) => !entry.day && !entry.isDone) : [];
  return some.length ? `<h3>Some day</h3>${some.slice(0, 5).map((entry) => renderWideRow(state, entry, day)).join('')}${some.length > 5 ? `<button type="button" class="link" data-action="calendar-view" data-view="agenda">${some.length - 5} more</button>` : ''}` : '';
}

const head = (state, day, now, extra = '') => `data-action="calendar-day" data-day="${day}" aria-label="${longDay(day)}${day === now.day ? ', today' : ''}${seasonWords(state, day)}${extra}"`;

function renderNext(state, day, now) {
  const { any, timed } = dayOf(state, day, now.day);
  const all = [...timed, ...any];
  return `
    <section class="cal-next" data-key="${day}">
      <button type="button" class="cal-next-head" ${head(state, day, now)}><b>${addDays(now.day, 1) === day ? 'Tomorrow' : named(day, { weekday: 'short' })}</b><strong>${Number(day.slice(8))}</strong>${seasonMark(state, day)}</button>
      <div>${seasonRows(state, day)}${all.slice(0, MAX_CHIPS).map((entry) => renderChip(state, entry, day, { hasDot: true })).join('')}${all.length > MAX_CHIPS ? `<button type="button" class="cal-more" ${head(state, day, now)}>${all.length - MAX_CHIPS} more</button>` : ''}${all.length || !knowsFree(state) ? '' : '<p class="cal-free">Free all day</p>'}</div>
    </section>`;
}

function renderSliver(state, day, now) {
  const { any, timed } = dayOf(state, day, now.day);
  const all = [...timed, ...any];
  return `
    <button type="button" class="cal-sliver" data-key="${day}" ${head(state, day, now, `, ${all.length ? `${all.length} planned` : knowsFree(state) ? 'free' : 'nothing planned here'}`)}>
      <b>${named(day, { weekday: 'short' })}</b><strong>${Number(day.slice(8))}</strong>${seasonMark(state, day)}
      <i>${all.slice(0, 5).map(renderDot).join('')}${all.length > 5 ? `<em>+${all.length - 5}</em>` : ''}</i>
      <span class="cal-sliver-text">${all.length ? escapeHtml(all.slice(0, 2).map(({ title }) => title).join(', ')) + (all.length > 2 ? `, and ${all.length - 2} more` : '') : knowsFree(state) ? 'Free' : ''}</span>
    </button>`;
}

/** What stands out later: what lasts days, what is for a whole day, and what does not repeat. Only weeks and months with something in them. */
function laterTiles(state, from, first) {
  const weeks = [0, 1, 2].map((index) => {
    const start = index ? addDays(startOfWeek(from, first), index * 7) : from;
    return { start, end: addDays(startOfWeek(from, first), index * 7 + 6), view: 'week' };
  });
  const month = firstOfMonth(addMonths(addDays(weeks[2].end, 1), weeks[2].end.slice(8) > '20' ? 1 : 0));
  const months = [0, 1].map((index) => ({ start: addMonths(month, index), end: addDays(addMonths(month, index + 1), -1), label: named(addMonths(month, index), { month: 'long' }), view: 'month' }));
  const tile = ({ start, end, label, view }) => {
    const all = entriesOf(state).filter((entry) => entry.day && !entry.isDone && entry.day <= end && entry.day >= start);
    const [big] = [...all].sort((a, b) => weight(b) - weight(a));
    if (!big) return '';
    return `<button type="button" class="cal-tile" data-action="calendar-view" data-view="${view}" data-day="${start}" data-key="${view}${start}"><b>${label || describeSpan(start, end)}</b><span>${renderDot(big)}${escapeHtml(big.title)}</span><em>${named(big.day, { day: 'numeric', month: 'short' })}${all.length > 1 ? `, and ${all.length - 1} more` : ''}</em></button>`;
  };
  const weekTiles = weeks.map(tile).filter(Boolean);
  const monthTiles = months.map(tile).filter(Boolean);
  return `${weekTiles.length ? `<h3>Later</h3>${weekTiles.join('')}` : ''}${monthTiles.length ? `<h3>Months</h3>${monthTiles.join('')}` : ''}`;
}

/** The later weeks and months, or one dim line when there is nothing in them. */
export function renderLater(state, from, first, now = civil(Date.now())) {
  const tiles = laterTiles(state, from, first);
  return `<aside class="cal-later" aria-label="Later">${tiles || `<p class="cal-none">${nothingAfter(addDays(from, -1), now)}</p>`}</aside>`;
}
const weight = (entry) => (entry.kind === 'event' ? 1 : 0) + (entry.source.key || entry.source.repeat ? 0 : 2) + (entry.lastDay > entry.day ? 2 : 0) + (isAnyTime(entry, entry.day) ? 1 : 0);
/** `22 – 27 Dec`, or `28 Dec – 3 Jan`. */
const describeSpan = (start, end) => `${named(start, { day: 'numeric', ...(start.slice(0, 7) === end.slice(0, 7) ? {} : { month: 'short' }) })} – ${named(end, { day: 'numeric', month: 'short' })}`;
