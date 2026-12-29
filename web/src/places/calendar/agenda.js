import { renderDesignAgenda } from '../../design/agenda.js';
import { identityOf } from '../../shared/identity.js';
import { addDays, civil, clockOf, named, weekdayOf } from './days.js';
import { calendarCoversDay, describeFree, describeNow, entriesOf, fromOn, isAnyTime, knowsFree, toOn } from './entries.js';
import { renderJoin, renderTick, renderWideRow } from './parts.js';
import { hasConnectedTaskApp, renderOpenInTodoist, taskDueWords } from '../taskApps/views.js';
import { escapeHtml } from '../../shared/html.js';
import { renderAllToday, renderRowMenu } from '../reminders/views.js';
import { iconSvg } from '../../shared/icons.js';
import { isMinimal, occasionsOf, seasonRows } from '../../shared/season.js';
import { needsFirstSource } from '../../frame/firstSource.js';

export function agendaOf(state, today = civil(Date.now()).day) {
  const { day: from } = state.calendar;
  const days = new Map([[from, []]]);
  const spans = [];
  const overdue = [];
  const undated = [];
  for (const entry of entriesOf(state)) {
    if (entry.isDone || !['event', 'reminder', 'task-app'].includes(entry.kind)) continue;
    if (!entry.day) {
      undated.push(entry);
    } else if ((entry.kind === 'reminder' || entry.kind === 'task-app') && entry.day < from && entry.day < today) {
      overdue.push(entry);
    } else if (entry.lastDay >= from) {
      if (entry.kind === 'event' && entry.day !== entry.lastDay) {
        spans.push(entry);
        continue;
      }
      const day = entry.day < from ? from : entry.day;
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(entry);
    }
  }
  const byStart = (day) => (a, b) =>
    (isAnyTime(a, day) ? -1 : fromOn(a, day)) - (isAnyTime(b, day) ? -1 : fromOn(b, day));
  return {
    current: days.get(from).sort(byStart(from)),
    upcoming: [...days].filter(([day]) => day !== from).sort(([a], [b]) => a.localeCompare(b)),
    spans,
    overdue,
    undated,
  };
}

export function renderAgenda(state) {
  const now = Date.now();
  const { day: today, minute } = civil(now);
  const { day: from } = state.calendar;
  const { current, upcoming, spans, overdue, undated } = agendaOf(state, today);
  const todayView = from === today;
  const currentEvent = todayView && current.find(entry => entry.kind === 'event' && entry.from !== null && entry.source.start <= now && entry.source.end > now);
  const nextEvent = currentEvent || (todayView && current.find(entry => entry.kind === 'event' && entry.from !== null && entry.source.start > now));
  const rows = (entries, day) => entries.map(entry => renderWideRow(state, entry, day, {
    agenda: true, timing: entry === currentEvent ? 'Now' : entry === nextEvent ? 'Next' : '',
  })).join('');
  const section = (title, key, body, date = '') => `
    <section class="cal-agenda-day" data-key="${key}" aria-labelledby="agenda-${key}">
      <h2 id="agenda-${key}">${title}${date ? ` <span>${date}</span>` : ''}</h2>
      <div>${body}</div>
    </section>`;
  const dateOf = day => named(day, { day: 'numeric', month: 'short' });
  const weekday = day => named(day, { weekday: 'long' });
  const tomorrow = addDays(from, 1);
  const isWeekend = day => [0, 6].includes(weekdayOf(day));
  const saturday = Array.from({ length: 7 }, (_, index) => addDays(from, index + 1)).find(day => weekdayOf(day) === 6);
  const sunday = addDays(saturday, 1);
  const later = addDays(sunday, 2);
  const byDay = new Map(upcoming);
  const dateGroup = (title, day, entries, date = dateOf(day)) => `
    <div class="cal-agenda-date" data-key="${day}">
      <h3>${title} <span>${date}</span></h3>
      <div>${seasonRows(state, day)}${entries || '<p class="cal-none">Nothing planned.</p>'}</div>
    </div>`;
  const future = [dateGroup('Tomorrow', tomorrow, rows(byDay.get(tomorrow) || [], tomorrow))];
  for (const [day, entries] of upcoming) {
    if (day <= tomorrow || day >= saturday || isWeekend(day)) continue;
    future.push(dateGroup(weekday(day), day, rows(entries, day)));
  }
  if (sunday > tomorrow) {
    const weekend = [saturday, sunday].filter(day => day > tomorrow && byDay.has(day));
    future.push(dateGroup('Weekend', saturday, weekend.map(day =>
      `<p class="cal-agenda-date-label">${weekday(day)}</p>${rows(byDay.get(day), day)}`).join(''), `${dateOf(saturday)} – ${dateOf(sunday)}`));
  }
  const monday = addDays(sunday, 1);
  if (monday > tomorrow && byDay.has(monday)) future.push(dateGroup(weekday(monday), monday, rows(byDay.get(monday), monday)));
  const distant = upcoming.filter(([day]) => day >= later);
  if (distant.length) future.push(dateGroup('Later', later, distant.map(([day, entries]) =>
    `<p class="cal-agenda-date-label">${dateOf(day)}</p>${rows(entries, day)}`).join(''), `From ${dateOf(later)}`));

  const covering = spans.filter(entry => entry.day <= from && entry.lastDay >= from);
  const combined = [...current, ...covering];
  const anyTime = combined.filter(entry => isAnyTime(entry, from));
  const timed = combined.filter(entry => !isAnyTime(entry, from)).sort((a, b) => fromOn(a, from) - fromOn(b, from));
  const free = knowsFree(state) && !anyTime.some(entry => entry.kind === 'event') &&
    describeFree(timed, anyTime, from, { from: todayView ? minute : 480 });
  return `<div class="cal-agenda">
    ${spans.length ? `<div class="cal-agenda-spans">${spans.map(entry => `
      <button type="button" data-action="open-entry" data-id="${escapeHtml(entry.id)}" class="cal-agenda-span">
        ${iconSvg('calendar', 16)}<span><strong>${escapeHtml(entry.title)}</strong>,
        ${entry.day <= from ? 'until' : `${dateOf(entry.day)} to`} ${weekday(entry.lastDay)} ${dateOf(entry.lastDay)}</span>
      </button>`).join('')}</div>` : ''}
    <div class="cal-agenda-columns">
      <div>
        ${section(todayView ? 'Today' : weekday(from), 'current',
          `${free ? `<div class="cal-agenda-free"><span>${todayView ? clockOf(minute) : ''}</span><div>${todayView ? '<strong>Now</strong>' : ''}<p>${free}</p></div></div>` : ''}
          ${seasonRows(state, from)}${rows(current, from) || '<p class="cal-none">No events or reminders.</p>'}`, dateOf(from))}
        ${overdue.length ? section('Overdue', 'overdue', overdue.map(entry => rows([entry], entry.day)).join('')) : ''}
      </div>
      <div>
        ${section('Upcoming', 'upcoming', future.join(''))}
        ${undated.length ? section('No date', 'undated', rows(undated, from)) : ''}
      </div>
    </div>
  </div>`;
}


/** The reference's right column: Tomorrow, the other weekdays that have something, Weekend, the Monday after and Later. */
export function agendaGroups(day, today, future, row, special = () => []) {
  const short = when => named(when, { weekday: 'short', day: 'numeric' });
  const tomorrow = addDays(day, 1);
  const saturday = Array.from({ length: 7 }, (_, index) => addDays(day, index + 1)).find(when => weekdayOf(when) === 6);
  const sunday = addDays(saturday, 1);
  const monday = addDays(sunday, 1);
  const rest = addDays(monday, 1);
  const entriesOn = when => [...special(when), ...(future.get(when) || []).map(entry => row(entry, when))];
  const groups = [{ title: day === today ? 'Tomorrow' : named(tomorrow, { weekday: 'long' }), dates: short(tomorrow), events: entriesOn(tomorrow) }];
  const onTheWeekend = [saturday, sunday].filter(when => when > tomorrow);
  for (const when of [...future.keys()].sort()) {
    if (when > tomorrow && when < saturday) groups.push({ title: named(when, { weekday: 'long' }), dates: named(when, { day: 'numeric' }), events: entriesOn(when) });
  }
  if (onTheWeekend.length) {
    groups.push({
      title: onTheWeekend.length === 2 ? 'Weekend' : named(sunday, { weekday: 'long' }), dates: onTheWeekend.map(short).join(', '),
      events: onTheWeekend.flatMap(when => entriesOn(when).map(event => onTheWeekend.length === 2
        ? { ...event, detail: [named(when, { weekday: 'long' }), event.detail].filter(Boolean).join(' · ') } : event)),
    });
  }
  if (future.has(monday)) groups.push({ title: named(monday, { weekday: 'long' }), dates: named(monday, { day: 'numeric' }), events: entriesOn(monday) });
  const distant = [...future.keys()].filter(when => when >= rest).sort();
  if (distant.length) {
    groups.push({
      title: 'Later', dates: `From ${short(rest)}`,
      events: distant.flatMap(when => entriesOn(when).map(event => ({
        ...event, time: named(when, { day: 'numeric', month: 'short' }),
        detail: [/^\d/.test(event.time) ? event.time : '', event.detail].filter(Boolean).join(' · '),
      }))),
    });
  }
  return groups;
}

/** Which key an entry belongs to: its calendar, or its reminder list. */
const keyOf = (entry) => entry.kind === 'reminder' ? `list:${entry.source?.list || 'Reminders'}` : entry.kind === 'event' ? `cal:${entry.source?.calendar || ''}` : '';

/** The calendars and lists under the Agenda title, each with its bar or ring. Pressing one hides it here. */
function renderAgendaKey(state, entries) {
  const off = new Set(state.calendar.keyOff || []);
  const calendars = (state.calendar.calendars || []).filter(({ id }) => entries.some(entry => keyOf(entry) === `cal:${id}`) || off.has(`cal:${id}`));
  const lists = [...new Set(entries.filter(entry => entry.kind === 'reminder').map(entry => entry.source?.list || 'Reminders'))];
  if (calendars.length + lists.length < 2) return '';
  const chip = (key, name, mark) => `<button type="button" class="cal-key-chip" data-action="agenda-key" data-key="${escapeHtml(key)}" aria-pressed="${!off.has(key)}" title="${off.has(key) ? 'Show' : 'Hide'} ${escapeHtml(name)}">${mark}<span>${escapeHtml(name)}</span></button>`;
  return `<div class="cal-key" role="group" aria-label="Calendars and reminder lists">
    ${calendars.map(({ id, name, tone }) => chip(`cal:${id}`, name || 'Calendar', `<i class="calbar tone-${escapeHtml(tone || 'today')}" aria-hidden="true"></i>`)).join('')}
    ${lists.length ? `${lists.length === 1 && lists[0] === 'Reminders' ? '' : '<span class="cal-key-label">Reminders</span>'}${lists.map(list => chip(`list:${list}`, list, `<i class="calring idr-${identityOf(list)}" aria-hidden="true"></i>`)).join('')}` : ''}
  </div>`;
}

/** One quiet line while no reminders are connected. Without a calendar, the notice above already offers it. */
function renderConnectReminders(state) {
  if (!state.isServerMode || !state.ready || state.isReadOnly || hasConnectedTaskApp(state) || needsFirstSource(state, 'event')) return '';
  return '<p class="cal-connect"><button type="button" class="text-btn" data-action="open-task-apps-settings">Connect Apple Reminders or Todoist</button></p>';
}

export function renderProductionAgenda(state, chrome) {
  const { day: today, minute } = civil(Date.now());
  const { day } = state.calendar;
  const all = agendaOf(state, today);
  const off = new Set(state.calendar.keyOff || []);
  const shown = (entries) => entries.filter(entry => !off.has(keyOf(entry)));
  const { current, upcoming, spans, overdue, undated } = {
    current: shown(all.current), upcoming: all.upcoming.map(([when, entries]) => [when, shown(entries)]).filter(([, entries]) => entries.length),
    spans: shown(all.spans), overdue: shown(all.overdue), undated: shown(all.undated),
  };
  const key = renderAgendaKey(state, [...all.current, ...all.upcoming.flatMap(([, entries]) => entries), ...all.spans, ...all.overdue]);
  const date = value => named(value, { weekday: 'long', day: 'numeric', month: 'short' });
  const row = (entry, when) => {
    const anytime = isAnyTime(entry, when);
    if (entry.kind === 'task-app') {
      const task = entry.source;
      const tick = state.isReadOnly ? '' : `<button type="button" class="cal-tick" data-action="complete-task-app" data-id="${escapeHtml(task.id)}" aria-label="Complete: ${escapeHtml(task.title)}" title="Complete"></button>`;
      return {
        id: entry.id,
        title: task.title,
        picked: false,
        look: `is-reminder is-task-app idr-${identityOf(task.project || 'Todoist')}`,
        time: anytime ? '' : clockOf(fromOn(entry, when)),
        detail: [taskDueWords(task), task.project].filter(Boolean).join(' · '),
        problem: state.reminderRows?.problems[entry.id],
        lead: tick,
        actions: `<span class="retained-ui">${renderOpenInTodoist(task)}${state.isReadOnly ? '' : renderRowMenu(entry.id, task.title, 'cal-later-btn')}</span>`,
      };
    }
    return {
      id: entry.id,
      title: entry.title,
      picked: state.calendar.selectedId === entry.id,
      // Hue locates: an event carries its calendar's colour as a bar, a reminder its list's colour as a ring.
      look: entry.kind === 'reminder' ? `is-reminder idr-${identityOf(entry.source?.list || 'Reminders')}` : `tone-${entry.tone}`,
      time: anytime ? (entry.kind === 'event' ? 'All day' : '') : clockOf(fromOn(entry, when)),
      problem: state.reminderRows?.problems[entry.id],
      detail: [entry.place?.split(/[,\n]/u)[0].trim(), !anytime && toOn(entry, when) > fromOn(entry, when)
        ? `Until ${clockOf(toOn(entry, when))}` : ''].filter(Boolean).join(' · '),
      // A reminder is ticked where its title starts, on a ring in its list's colour.
      lead: entry.kind === 'reminder' ? renderTick(entry, state) : '',
      actions: entry.kind === 'reminder' ? (state.isReadOnly ? '' : `<span class="retained-ui">${renderRowMenu(entry.id, entry.title, 'cal-later-btn')}</span>`) : renderJoin(entry),
    };
  };
  const covering = spans.filter(entry => entry.day <= day);
  const future = new Map(upcoming.map(([when, entries]) => [when, [...entries]]));
  for (const entry of spans.filter(entry => entry.day > day)) {
    future.set(entry.day, [...(future.get(entry.day) || []), entry]);
  }
  const special = (when) => (isMinimal(state) ? [] : occasionsOf(state, when))
    .map(({ name, emoji }) => ({ title: `${emoji} ${name}`, season: true }));
  for (let count = 1; count <= 14; count += 1) {
    const when = addDays(day, count);
    if (special(when).length && !future.has(when)) future.set(when, []);
  }
  const later = agendaGroups(day, today, future, row, special);
  const anyTime = current.filter(entry => isAnyTime(entry, day));
  const timed = current.filter(entry => !isAnyTime(entry, day));
  const free = day === today && calendarCoversDay(state.calendar, day) && knowsFree(state) && describeNow([...current, ...covering], day, minute);
  const todayRows = current.map(entry => row(entry, day));
  const seasonToday = special(day);
  if (free) {
    const index = timed.findIndex(entry => fromOn(entry, day) > minute);
    const position = index < 0 ? todayRows.length : anyTime.length + index;
    if (index >= 0) todayRows[position].next = true;
    todayRows.splice(position, 0, { time: clockOf(minute), title: 'Now', detail: free });
  }
  return renderDesignAgenda({
    ...chrome,
    notices: key + (chrome?.notices || ''),
    dayTitle: day === today ? 'Today' : date(day),
    dayDate: day === today ? date(day) : '',
    overdue: overdue.map(entry => row(entry, entry.day)),
    overdueTools: renderAllToday(state),
    undated: undated.map(entry => row(entry, day)),
    allDay: covering.map(entry => ({ id: entry.id, title: entry.title, end: date(entry.lastDay), look: `tone-${entry.tone}` })),
    today: [...seasonToday, ...todayRows],
    afterToday: renderConnectReminders(state),
    later,
  });
}
