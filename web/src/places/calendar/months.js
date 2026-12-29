/** A month in weeks, and twelve months in one view. */
import { escapeHtml } from '../../shared/html.js';
import { addMonths, civil, firstOfMonth, longDay, named, weekdayOf, weeksOfMonth } from './days.js';
import { entriesOf, onDay } from './entries.js';
import { seasonMark, seasonWords } from '../../shared/season.js';
import { renderChip, renderDot } from './parts.js';
import { renderFocus } from './upcoming.js';

const MAX_CHIPS = 3;

const weekdays = (first, length) => Array.from({ length: 7 }, (_, index) => named(`2026-12-${13 + ((first + index) % 7)}`, { weekday: length }));

export function renderMonthView(state, { first }) {
  const { day: chosen, isPhone } = state.calendar;
  const now = civil(Date.now());
  const days = weeksOfMonth(chosen, first);
  return `
    <div class="cal-month" data-weeks="${days.length / 7}">
      <div class="cal-month-head" aria-hidden="true">${weekdays(first, isPhone ? 'narrow' : 'short').map((name) => `<span>${name}</span>`).join('')}</div>
      <div class="cal-month-days">
        ${days.map((day) => {
          const all = onDay(entriesOf(state), day);
          const look = [day.slice(0, 7) === chosen.slice(0, 7) ? '' : 'is-other', day < now.day ? 'is-past' : '', day === now.day ? 'is-today' : '', isPhone && day === chosen ? 'is-chosen' : ''].join(' ');
          const name = `${longDay(day)}${day === now.day ? ', today' : ''}${seasonWords(state, day)}${all.length ? `, ${all.length} planned` : ''}`;
          if (isPhone) return `<button type="button" class="cal-month-day ${look}" data-action="calendar-day" data-day="${day}" data-key="${day}" aria-label="${name}" aria-pressed="${day === chosen}"><b>${Number(day.slice(8))}</b>${seasonMark(state, day)}<i>${all.slice(0, 3).map(renderDot).join('')}</i></button>`;
          return `
            <div class="cal-month-day ${look}" data-action="add-on-day" data-day="${day}" data-key="${day}">
              <button type="button" class="cal-month-number" data-action="calendar-view" data-view="day" data-day="${day}" aria-label="${name}">${Number(day.slice(8))}</button>${seasonMark(state, day)}
              ${all.slice(0, all.length > MAX_CHIPS ? MAX_CHIPS - 1 : MAX_CHIPS).map((entry) => renderChip(state, entry, day)).join('')}
              ${all.length > MAX_CHIPS ? `<button type="button" class="cal-more" data-action="calendar-view" data-view="day" data-day="${day}" aria-label="${all.length - MAX_CHIPS + 1} more on ${longDay(day)}">+${all.length - MAX_CHIPS + 1}</button>` : ''}
            </div>`;
        }).join('')}
      </div>
      ${isPhone ? renderFocus(state, chosen, now) : ''}
    </div>`;
}

/** From this month on. The darker the day, the more there is. */
export function renderYear(state, { first }) {
  const now = civil(Date.now());
  const start = firstOfMonth(now.day);
  const end = addMonths(start, 12);
  const preferred = state.calendar.yearFocusDay || state.calendar.day;
  const entryDay = preferred >= start && preferred < end ? preferred : now.day;
  const count = new Map();
  const entries = entriesOf(state).filter((entry) => entry.day);
  for (const entry of entries) if (!entry.source.key && !entry.isDone) count.set(entry.day, [...(count.get(entry.day) || []), entry]);
  return `<div class="cal-year">${Array.from({ length: 12 }, (_, index) => addMonths(start, index)).map((month) => {
    const gap = (weekdayOf(month) - first + 7) % 7;
    const days = Number(new Date(`${addMonths(month, 1)}T00:00:00Z`).getTime() - new Date(`${month}T00:00:00Z`).getTime()) / 86_400_000;
    const big = entries.filter((entry) => entry.day.slice(0, 7) === month.slice(0, 7) && entry.kind === 'event' && !entry.source.key).sort((a, b) => Number(b.from === null) - Number(a.from === null) || a.day.localeCompare(b.day)).slice(0, 3);
    return `
      <section data-key="${month}" aria-label="${named(month, { month: 'long', year: 'numeric' })}">
        <button type="button" class="cal-year-name" data-action="calendar-view" data-view="month" data-day="${month}">${named(month, { month: 'long' })}${month.slice(5, 7) === '01' || month === `${now.day.slice(0, 7)}-01` ? ` <span>${month.slice(0, 4)}</span>` : ''}</button>
        <div>${Array(gap).fill('<span></span>').join('')}${Array.from({ length: days }, (_, at) => `${month.slice(0, 8)}${String(at + 1).padStart(2, '0')}`).map((day) => {
          const all = count.get(day) || [];
          return `<button type="button" tabindex="${day === entryDay ? 0 : -1}" data-year-day data-key="${day}" data-action="calendar-view" data-view="day" data-day="${day}"${day === now.day ? ' aria-current="date"' : ''} class="${all.length ? `is-busy-${Math.min(3, all.length)} tone-${all[0].tone}` : ''} ${day < now.day ? 'is-past' : ''} ${day === now.day ? 'is-today' : ''}" aria-label="${longDay(day)}${all.length ? `, ${all.length} planned` : ''}"${all.length ? ` title="${escapeHtml(all.slice(0, 3).map(({ title }) => title).join(', '))}"` : ''}>${Number(day.slice(8))}</button>`;
        }).join('')}</div>
        ${big.map((entry) => `<button type="button" class="cal-year-event" data-action="calendar-view" data-view="day" data-day="${entry.day}">${renderDot(entry)}<span>${escapeHtml(entry.title)}</span><em>${Number(entry.day.slice(8))}</em></button>`).join('')}
      </section>`;
  }).join('')}</div>`;
}
