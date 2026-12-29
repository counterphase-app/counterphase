/** Hours from top to bottom, for a day or a week. Where a block stands is in its `data-at`, see arrange.js. */
import { escapeHtml } from '../../shared/html.js';
import { civil, clockOf, daysFrom, longDay, named, startOfWeek } from './days.js';
import { dayOf, describeFree, fromOn, knowsFree, layOut, toOn } from './entries.js';
import { renderChip, renderWideRow } from './parts.js';
import { seasonMark, seasonRows, seasonWords } from '../../shared/season.js';

const LEAST_MINUTES = 30;

export function renderGrid(state, { days, kind }) {
  const now = civil(Date.now());
  const columns = days.map((day) => ({ day, ...dayOf(state, day, now.day) }));
  // A day's list has its own row for a special day. A week has the mark at the top.
  const season = kind === 'day' ? seasonRows(state, days[0]) : '';
  const hasAny = season || columns.some(({ any }) => any.length);
  return `
    <div class="cal-grid is-${kind}" data-days="${days.length}">
      <div class="cal-grid-head">
        <span></span>${columns.map(({ day }) => `<button type="button" data-action="calendar-view" data-view="${kind === 'week' ? 'day' : 'upcoming'}" data-day="${day}" class="${day === now.day ? 'is-today' : ''}" aria-label="${longDay(day)}${day === now.day ? ', today' : ''}${seasonWords(state, day)}">${named(day, { weekday: kind === 'week' ? 'short' : 'long' })} <b>${Number(day.slice(8))}</b>${seasonMark(state, day)}</button>`).join('')}
      </div>
      ${hasAny ? `<div class="cal-grid-any"><span>Any time</span>${columns.map(({ day, any }) => `<div>${season}${any.map((entry) => renderChip(state, entry, day)).join('')}</div>`).join('')}</div>` : ''}
      <div class="cal-grid-scroll" data-scroll-to="${firstHour(columns, days.includes(now.day) ? now.minute : null)}" data-scroll-key="${kind} ${days[0]}">
        <div class="cal-grid-body">
          <div class="cal-grid-hours" aria-hidden="true">${Array.from({ length: 23 }, (_, index) => `<span data-at="${(index + 1) * 60}">${clockOf((index + 1) * 60)}</span>`).join('')}</div>
          ${columns.map((column) => renderColumn(state, column, now, kind)).join('')}
        </div>
      </div>
    </div>`;
}

/** The first thing of the day is in view, and so is the time that it is now. */
function firstHour(columns, minute) {
  const starts = columns.flatMap(({ day, timed }) => timed.filter((entry) => entry.day === day).map((entry) => fromOn(entry, day)));
  return Math.max(0, Math.min(480, ...starts, minute === null ? 480 : Math.max(360, minute)) - 30);
}

function renderColumn(state, { day, timed }, now, kind) {
  const blocks = timed.map((entry) => ({ from: fromOn(entry, day), to: Math.max(toOn(entry, day), fromOn(entry, day) + LEAST_MINUTES) }));
  const places = layOut(blocks);
  return `
    <div class="cal-grid-day" data-action="add-at" data-day="${day}" data-key="${day}">
      ${day === now.day ? `<hr class="cal-now" data-at="${now.minute}" aria-label="Now">` : ''}
      ${timed.map((entry, index) => {
        const { from, to } = blocks[index];
        const { lane, lanes } = places[index];
        return `<div class="cal-block ${to - from >= 50 ? 'is-tall' : ''}" data-key="${escapeHtml(`${day} ${entry.id}`)}" data-at="${from}" data-long="${to - from}" data-lane="${lane}" data-lanes="${lanes}">${renderChip(state, entry, day, { hasMore: to - from >= 75 && kind === 'day' })}</div>`;
      }).join('')}
    </div>`;
}

export const weekOf = (day, first) => daysFrom(startOfWeek(day, first), 7);

/** On a phone seven columns are too narrow to read, so the week goes down the page: every day with its own times. */
export function renderWeekList(state, days) {
  const now = civil(Date.now());
  return `
    <div class="cal-week">
      <div class="cal-strip" role="group" aria-label="Days of this week">${days.map((day) => {
        const { any, timed } = dayOf(state, day, now.day);
        return `<button type="button" data-action="jump-to-day" data-day="${day}" class="${day === now.day ? 'is-today' : ''}" aria-label="${longDay(day)}, ${any.length + timed.length ? `${any.length + timed.length} planned` : knowsFree(state) ? 'free' : 'nothing planned here'}${seasonWords(state, day)}">${named(day, { weekday: 'narrow' })}<b>${Number(day.slice(8))}</b>${seasonMark(state, day)}<i>${[...timed, ...any].slice(0, 3).map((entry) => `<u class="tone-${entry.tone}"></u>`).join('')}</i></button>`;
      }).join('')}</div>
      <div class="cal-week-days" data-scroll-day="${days.includes(now.day) ? now.day : days[0]}" data-scroll-key="week ${days[0]}">
        ${days.map((day) => {
          const { any, timed } = dayOf(state, day, now.day);
          const free = day < now.day || !knowsFree(state) ? '' : describeFree(timed, any, day, { from: day === now.day ? now.minute : 0 });
          return `
            <section data-day="${day}" class="${day === now.day ? 'is-today' : ''} ${day < now.day ? 'is-past' : ''}" aria-label="${longDay(day)}">
              <header><button type="button" data-action="calendar-view" data-view="day" data-day="${day}">${named(day, { weekday: 'long' })} <b>${Number(day.slice(8))}</b></button><span>${free}</span>
                <button type="button" class="cal-week-add" data-action="add-entry" data-day="${day}" aria-label="Add on ${longDay(day)}">+</button></header>
              ${seasonRows(state, day)}${[...any, ...timed].map((entry) => renderWideRow(state, entry, day)).join('')}
            </section>`;
        }).join('')}
      </div>
    </div>`;
}

