/** One event or reminder, as the views show it. */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { renderOpenInTodoist, taskDueWords } from '../taskApps/views.js';
import { clockOf } from './days.js';
import { fromOn, hoursOf, isAnyTime, toOn } from './entries.js';

const look = (entry, state) => `tone-${entry.tone} ${entry.kind === 'reminder' ? 'is-reminder' : ''} ${entry.isDone ? 'is-done' : ''} ${state.calendar.selectedId === entry.id ? 'is-picked' : ''}`;
export const opens = (entry) => `data-action="open-entry" data-id="${escapeHtml(entry.id)}"`;
const spoken = (entry) => [entry.title, entry.kind === 'reminder' ? 'reminder' : entry.kind === 'parcel' ? 'parcel' : '', hoursOf(entry) || (entry.kind === 'event' ? 'All day' : 'Any time'), entry.place || ''].filter(Boolean).join(', ');

/** A small block for a column, a week or a month. @param {string} day   The time is the one on this day */
export function renderChip(state, entry, day, { hasMore = false, hasDot = false } = {}) {
  const time = isAnyTime(entry, day) ? '' : clockOf(fromOn(entry, day));
  // Something of several days reads as one bar over its days.
  const span = entry.kind === 'event' && entry.day !== entry.lastDay ? `${entry.day < day ? 'came-from' : ''} ${entry.lastDay > day ? 'goes-on' : ''}` : '';
  const head = hasDot ? `<span class="cal-chip-meta">${renderDot(entry)}${time ? `<i>${time}</i>` : ''}</span>` : time ? `<i>${time}</i>` : '';
  return `<button type="button" class="cal-chip ${look(entry, state)} ${span}" ${opens(entry)} data-key="${escapeHtml(`${day} ${entry.id}`)}" aria-label="${escapeHtml(spoken(entry))}">${head}<b>${escapeHtml(entry.title)}</b>${hasMore && entry.place ? `<span>${escapeHtml(entry.place)}</span>` : ''}</button>`;
}

/** The round mark that ticks a reminder off. */
export const renderTick = (entry, state) =>
  `<button type="button" class="cal-tick" data-action="tick-reminder" data-id="${escapeHtml(entry.id)}" aria-pressed="${Boolean(entry.isDone)}" aria-label="${entry.isDone ? 'Open again' : 'Done'}: ${escapeHtml(entry.title)}" title="${entry.isDone ? 'Open again' : 'Done'} (${escapeHtml(shortcutLabelOf(state?.shortcuts, 'calendarTick'))})">${entry.isDone ? iconSvg('check', 13) : ''}</button>`;

/** A wide row for a day that has the room. */
export function renderWideRow(state, entry, day, { agenda = false, timing = '' } = {}) {
  if (entry.kind === 'task-app') {
    const task = entry.source;
    const detail = [taskDueWords(task), task.project].filter(Boolean);
    const when = isAnyTime(entry, day) ? '' : clockOf(fromOn(entry, day));
    return `
      <div class="cal-row is-reminder is-task-app tone-${entry.tone}" data-key="${escapeHtml(`row ${entry.id}`)}" data-task-id="${escapeHtml(task.id)}">
        <div class="cal-row-open">
          ${when || agenda ? `<span class="cal-when">${escapeHtml(when)}</span>` : ''}
          <span class="cal-text"><b>${escapeHtml(task.title)}</b>${detail.map((text) => `<span>${escapeHtml(text)}</span>`).join('')}</span>
        </div>
        ${renderOpenInTodoist(task)}
        ${state.isReadOnly ? '' : `<button type="button" class="cal-tick" data-action="complete-task-app" data-id="${escapeHtml(task.id)}" aria-label="Complete: ${escapeHtml(task.title)}" title="Complete"></button>`}
      </div>`;
  }
  const isWhole = isAnyTime(entry, day);
  const from = isWhole ? '' : clockOf(fromOn(entry, day));
  const to = isWhole || toOn(entry, day) === fromOn(entry, day) ? '' : clockOf(toOn(entry, day));
  const { source } = entry;
  const when = isWhole && agenda ? (entry.kind === 'event' ? 'All day' : entry.day ? 'Any time' : '') : from;
  const later = agenda && entry.kind === 'reminder' && !entry.isDone
    ? `<button type="button" class="cal-later-btn" data-action="put-off" data-id="${escapeHtml(entry.id)}" aria-haspopup="menu" aria-label="Postpone ${escapeHtml(entry.title)}">Later</button>` : '';
  const detail = entry.kind === 'reminder' ? [entry.isOverdue ? source.due : '', source.note?.split('\n')[0]] : [entry.place, isWhole && entry.day !== entry.lastDay ? hoursOf(entry) : agenda && to ? `Until ${to}` : ''];
  return `
    <div class="cal-row ${look(entry, state)}${timing ? ' is-agenda-highlight' : ''}" data-key="${escapeHtml(`row ${entry.id}`)}">
      <button type="button" class="cal-row-open" ${opens(entry)} aria-label="${escapeHtml(timing ? `${timing}, ${spoken(entry)}` : spoken(entry))}">
        ${when || agenda ? `<span class="cal-when">${when}${to && !agenda ? `<br>${to}` : ''}</span>` : ''}
        <span class="cal-text"><b>${escapeHtml(entry.title)}</b>${detail.filter(Boolean).map((text) => `<span>${escapeHtml(text)}</span>`).join('')}</span>
      </button>
      ${later}
      ${entry.kind === 'reminder' ? renderTick(entry, state) : renderJoin(entry)}
    </div>`;
}

/** A link to a call that is written in the place or the note. */
export function callOf({ kind, source, place = '' }) {
  if (kind !== 'event') return null;
  const found = `${place} ${source.url || ''} ${source.note || ''}`.match(/https:\/\/(?:[\w-]+\.)*(?:zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|whereby\.com|meet\.jit\.si|webex\.com)\/[^\s<>"')]+/i);
  return found?.[0] || null;
}
const JOIN_MS = 15 * 60_000;
export function renderJoin(entry) {
  const link = callOf(entry);
  const now = Date.now();
  if (!link || entry.source.start - now > JOIN_MS || entry.source.end < now) return '';
  return `<a class="btn" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Join</a>`;
}

export const renderDot = (entry) => `<u class="tone-${entry.tone} ${entry.kind === 'reminder' ? 'is-reminder' : ''}"></u>`;
