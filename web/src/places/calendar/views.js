import { needsFirstSource, renderFirstCalendar } from '../../frame/firstSource.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { renderAgenda, renderProductionAgenda } from './agenda.js';
import { renderCard } from './card.js';
import { civil, firstWeekday, named, startOfWeek, addDays } from './days.js';
import { renderGrid, renderWeekList, weekOf } from './grid.js';
import { renderMonthView, renderYear } from './months.js';
import { VIEWS } from './state.js';
import { renderUpcoming } from './upcoming.js';

export function renderCalendar(state, designed = false) {
  const { view, day, isPhone, settings } = state.calendar;
  const first = firstWeekday(settings.weekStart);
  if (designed && view === 'agenda') {
    const notices = renderWaiting(state);
    return `<div class="cal is-agenda tone-today">
      <div class="cal-body">${renderProductionAgenda(state, {
        controls: `<div class="retained-ui">${renderHead(state, first)}</div>`,
        notices: notices && `<div class="retained-ui">${notices}</div>`,
      })}</div>
      <div class="retained-ui">${renderCard(state)}</div></div>`;
  }
  const body = {
    upcoming: () => renderUpcoming(state, { first }),
    day: () => renderGrid(state, { days: [day], kind: 'day' }),
    week: () => (isPhone ? renderWeekList(state, weekOf(day, first)) : renderGrid(state, { days: weekOf(day, first), kind: 'week' })),
    month: () => renderMonthView(state, { first }),
    year: () => renderYear(state, { first }),
    agenda: () => renderAgenda(state),
  }[view]();
  return `
    <div class="cal is-${view} tone-today">
      ${renderHead(state, first)}
      ${renderWaiting(state)}
      <div class="cal-body">${body}</div>
      ${renderCard(state)}
    </div>`;
}

function titleOf({ view, day, isPhone }, first) {
  // A phone only names the year when it is another one.
  const isThisYear = day.slice(0, 4) === civil(Date.now()).day.slice(0, 4);
  const monthYear = isPhone ? { month: 'short', ...(isThisYear ? {} : { year: '2-digit' }) } : { month: 'long', year: 'numeric' };
  if (view === 'year') return isPhone ? 'Twelve months' : 'The next twelve months';
  if (view === 'day') return named(day, isPhone ? { day: 'numeric', ...monthYear } : { day: 'numeric', ...monthYear });
  if (view !== 'week') return named(day, monthYear);
  const start = startOfWeek(day, first);
  const end = addDays(start, 6);
  return start.slice(0, 7) === end.slice(0, 7) ? named(start, monthYear) : `${isPhone ? named(start, { month: 'short' }) : named(start, { month: 'short', ...(start.slice(0, 4) === end.slice(0, 4) ? {} : { year: 'numeric' }) })} – ${named(end, { month: 'short', ...(isPhone ? {} : { year: 'numeric' }) })}`;
}

function renderHead(state, first) {
  const { view, day } = state.calendar;
  const isAgenda = view === 'agenda';
  const isNow = day === civil(Date.now()).day;
  const step = (count, icon, label) => `<button type="button" class="icon-btn" data-action="calendar-step" data-count="${count}" aria-label="${label}" title="${label}">${iconSvg(icon, 16)}</button>`;
  return `
    <header class="cal-head list-title">
      <h1 tabindex="-1">${isAgenda ? 'Agenda' : titleOf(state.calendar, first)}</h1>
      ${view === 'year' ? '' : `<div class="cal-steps">${step(-1, 'back', 'Back')}<button type="button" class="btn" data-action="calendar-today" ${isNow ? 'aria-current="date"' : ''} title="Today (${escapeHtml(shortcutLabelOf(state.shortcuts, 'calendarToday'))})">Today</button>${step(1, 'forward', 'Forward')}</div>`}
      <div class="cal-tools">
        <button type="button" class="btn cal-pick" data-action="pick-calendar-view" aria-haspopup="menu">${isAgenda ? '<span>View</span>' : VIEWS.find(({ id }) => id === view).label}${iconSvg('down', 13)}</button>
        ${isAgenda
          ? `<button type="button" class="btn is-first tone-today cal-add" data-action="add-entry" data-day="${day}">Add</button>`
          : `<button type="button" class="btn is-first tone-today cal-add" data-action="add-entry" title="Add (${escapeHtml(shortcutLabelOf(state.shortcuts, 'calendarAdd'))})" aria-label="Add an event or a reminder">${iconSvg('plus', 15)}<span>Add</span></button>`}
      </div>
    </header>`;
}

/** Changes that are on their way or were refused, and what an agent suggested. */
function renderWaiting(state) {
  const { waiting } = state.calendar;
  const suggestions = state.reminders?.suggestions || [];
  const taskProposals = state.taskApps?.proposals || [];
  const failed = waiting.filter((one) => one.failed);
  const sending = waiting.length - failed.length;
  const isFirst = needsFirstSource(state, 'event');
  if (!waiting.length && !suggestions.length && !taskProposals.length && !isFirst) return '';
  return `<div class="cal-notices">
    ${isFirst ? renderFirstCalendar(state) : ''}
    ${sending ? `<p>${iconSvg('clock', 15)}<span>${sending === 1 ? 'One change is' : `${sending} changes are`} waiting to sync with your calendar.</span></p>` : ''}
    ${failed.map(({ id, title, failed: why }) => `<p data-key="${escapeHtml(id)}">${iconSvg('need', 15)}<span><b>${escapeHtml(title)}</b> ${escapeHtml(why)}</span><button type="button" class="btn" data-action="dismiss-waiting" data-id="${escapeHtml(id)}">OK</button></p>`).join('')}
    ${suggestions.map((one) => `<p data-key="${escapeHtml(one.id)}">${iconSvg('brief', 15)}<span>An agent suggests <b>${escapeHtml(one.title)}</b>${one.day ? `, ${named(one.day, { weekday: 'long', day: 'numeric', month: 'long' })}${one.time ? ` at ${escapeHtml(one.time)}` : ''}` : ''}${one.place ? `, ${escapeHtml(one.place)}` : ''}</span><button type="button" class="btn" data-action="take-suggestion" data-id="${escapeHtml(one.id)}">Look and add</button><button type="button" class="btn" data-action="drop-suggestion" data-id="${escapeHtml(one.id)}">Not now</button></p>`).join('')}
    ${taskProposals.map((one) => `<p data-key="${escapeHtml(one.id)}">${iconSvg('check', 15)}<span>An agent proposes a Todoist task: <b>${escapeHtml(one.title)}</b>${one.dueDay ? `, ${named(one.dueDay, { weekday: 'long', day: 'numeric', month: 'long' })}` : ''}${one.project ? `, ${escapeHtml(one.project)}` : ''}</span><button type="button" class="btn" data-action="task-proposal-take" data-id="${escapeHtml(one.id)}">Look and add</button><button type="button" class="btn" data-action="task-proposal-drop" data-id="${escapeHtml(one.id)}">Not now</button></p>`).join('')}
  </div>`;
}
