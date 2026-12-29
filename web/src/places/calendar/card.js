/** The one card of the calendar: what something is, a line to add something, or a form to change it. */
import { renderAskButton, renderBriefButtons } from '../../reader/commands.js';
import { renderMic, withMic } from '../../shared/dictation/mic.js';
import { escapeHtml, isSafeExternalHref } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { addTaskLabel, hasConnectedTaskApp } from '../taskApps/views.js';
import { addDays, civil, clockOf, longDay, minuteOf, named, shortDay } from './days.js';
import { entriesOf, hoursOf } from './entries.js';
import { guessKind, soundsLikeReminder } from './plainWords.js';
import { callOf } from './parts.js';
import { ALERTS, describeRepeat, REPEATS } from './when.js';

export function renderCard(state) {
  const { card } = state.calendar;
  if (!card) return '';
  const entry = card.id ? entriesOf(state).find(({ id }) => id === card.id) : null;
  if ((card.id && !entry) || entry?.kind === 'task-app') return '';
  const html = { entry: renderEntry, add: renderAdd, form: renderForm }[card.kind](state, card, entry);
  const title = { entry: entry?.title, add: 'Add to your calendar', form: entry ? 'Change' : 'Add' }[card.kind];
  return `<div class="cal-card is-${card.kind} ${entry ? `tone-${entry.tone}` : 'tone-today'}" role="dialog" aria-labelledby="cal-card-title" data-key="card ${card.kind} ${escapeHtml(card.id || card.seq || '')}" data-anchor="${escapeHtml(card.id || '')}" data-anchor-day="${card.day || ''}" data-anchor-minute="${card.time ? minuteOf(card.time) : ''}">
    <header><h2 id="cal-card-title" tabindex="-1">${escapeHtml(title)}</h2><button type="button" class="icon-btn" data-action="close-card" aria-label="Close">${iconSvg('close', 15)}</button></header>
    ${html}
    ${card.error ? `<p class="cal-error" role="alert">${escapeHtml(card.error)}</p>` : ''}
  </div>`;
}

const fact = (icon, html) => (html ? `<p>${iconSvg(icon, 15)}<span>${html}</span></p>` : '');
const btn = (action, label, icon, more = '') => `<button type="button" class="btn" data-action="${action}" ${more}>${icon ? iconSvg(icon, 15) : ''}<span>${label}</span></button>`;

/** Why something cannot be changed here, or nothing when it can. */
export function whyFixed(state, entry) {
  if (entry.kind === 'reminder') return '';
  const calendar = state.calendar.calendars.find(({ id }) => id === entry.source.calendar);
  if (!calendar) return 'This calendar is gone.';
  if (calendar.kind === 'file') return `“${calendar.name}” is a file, so it is read-only.`;
  if (calendar.kind === 'web') return `“${calendar.name}” is a web calendar, so it is read-only here. Change it where it was made.`;
  if (!calendar.canWrite) return `“${calendar.name}” is read-only for you.`;
  return entry.source.isInvited ? 'Other people are invited, so change this in your calendar app.' : '';
}

function describeDays(entry) {
  const { day: today } = civil(Date.now());
  const far = (day) => (Math.abs(Number(day.slice(0, 4)) - Number(today.slice(0, 4))) ? ` ${day.slice(0, 4)}` : '');
  if (!entry.day) return 'Some day';
  if (entry.day !== entry.lastDay) return `${longDay(entry.day)}${far(entry.day)}${entry.from === null ? '' : `, ${clockOf(entry.from)}`} to ${longDay(entry.lastDay)}${far(entry.lastDay)}${entry.to === null ? '' : `, ${clockOf(entry.to)}`}`;
  return `${longDay(entry.day)}${far(entry.day)}${hoursOf(entry) ? `, ${hoursOf(entry)}` : ''}`;
}

function renderEntry(state, card, entry) {
  const { source } = entry;
  const isReminder = entry.kind === 'reminder';
  const calendar = state.calendar.calendars.find(({ id }) => id === source.calendar);
  const fixed = whyFixed(state, entry);
  const note = card.detail?.note ?? source.note;
  const link = callOf({ ...entry, source: { ...source, note } });
  const alert = ALERTS.find(([id]) => id === source.alert);
  const linked = (source.items || []).map((id) => state.items.find((item) => item.id === id)).filter(Boolean);
  return `
    <div class="cal-facts">
      ${fact('clock', `${escapeHtml(describeDays(entry))}${entry.isOverdue ? ` <b class="is-late">${escapeHtml(source.due)}</b>` : ''}`)}
      ${fact('undo', isReminder ? (source.repeat ? describeRepeat(source.repeat) : '') : source.key ? 'Part of a series' : '')}
      ${fact('folder', entry.place ? escapeHtml(entry.place) : '')}
      ${fact('calendar', isReminder ? `Reminder in ${escapeHtml(source.list)}` : calendar ? escapeHtml(calendar.name) : '')}
      ${fact('need', !isReminder && alert && alert[0] !== null ? `Alert: ${alert[1].toLowerCase()}` : '')}
      ${fact('link', source.url && isSafeExternalHref(source.url) ? `<a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.url)}</a>` : '')}
      ${note ? `<p class="cal-note">${escapeHtml(note)}${source.isNoteCut || card.detail?.isNoteCut ? '…' : ''}</p>` : ''}
      ${linked.map((item) => `<button type="button" class="cal-linked" data-action="open-linked" data-id="${escapeHtml(item.id)}">${iconSvg(item.kind === 'event' ? 'calendar' : item.kind, 15)}<span><b>${escapeHtml(item.title)}</b><em>${escapeHtml(item.sourceLabel || '')}</em></span></button>`).join('')}
      ${fixed ? fact('lock', escapeHtml(fixed)) : ''}
    </div>
    <footer>
      ${link ? `<a class="btn is-first tone-today" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Join</a>` : ''}
      ${isReminder ? btn('tick-reminder', entry.isDone ? 'Open again' : 'Done', 'check', `data-id="${escapeHtml(entry.id)}"`) : ''}
      ${isReminder && !entry.isDone ? btn('put-off', 'Later', 'later', 'aria-haspopup="menu"') : ''}
      ${!state.isReadOnly && hasConnectedTaskApp(state) && !entry.isDone ? btn('open-task-add', addTaskLabel(state), 'check', `data-kind="${escapeHtml(entry.kind)}" data-id="${escapeHtml(entry.id)}"`) : ''}
      ${renderAskEvent(state, entry)}
      ${renderBriefEvent(state, entry)}
      ${fixed || entry.isDone ? '' : btn('edit-entry', 'Edit', 'text')}
      ${fixed ? '' : `<button type="button" class="icon-btn" data-action="remove-entry" aria-label="Remove" title="Remove (${escapeHtml(shortcutLabelOf(state.shortcuts, 'calendarRemove'))})">${iconSvg('trash', 16)}</button>`}
    </footer>`;
}

/** Backing store item for a calendar event, when present. */
function eventItemFor(state, entry) {
  return entry.kind === 'event'
    ? state.items.find((one) => one.kind === 'event' && (one.extra?.event === entry.id || one.id === entry.id)) || null
    : null;
}

/** An event of an account that the agent may read. */
function renderAskEvent(state, entry) {
  const item = eventItemFor(state, entry);
  return item ? renderAskButton(state, item) : '';
}

/** Pin to Brief, Add to today's Brief and More menu for a calendar event. */
function renderBriefEvent(state, entry) {
  const item = eventItemFor(state, entry);
  if (!item || state.isReadOnly) return '';
  const id = escapeHtml(item.id);
  return `${renderBriefButtons(state, item)}<button type="button" class="icon-btn" data-action="open-menu" data-menu="item" data-id="${id}" aria-haspopup="menu" aria-label="More actions" title="More actions">${iconSvg('dots', 16)}</button>`;
}

// ---- Adding in ordinary words ----

export const homesOf = (state) => state.calendar.calendars.filter(({ canWrite }) => canWrite);
export function homeOfNew(state, id) {
  const homes = homesOf(state);
  return homes.find((one) => one.id === (id || state.calendar.settings.newIn)) || homes[0] || null;
}

/**
 * The line as it will be kept: the day that was clicked counts when the words name none, and the switch counts above
 * the guess.
 */
export function plannedOf(state, card) {
  const { meaning } = card;
  if (!meaning) return null;
  const { day: today } = civil(Date.now());
  const title = meaning.title || (soundsLikeReminder(card.text) && (meaning.day || meaning.time) ? 'Reminder' : '');
  if (!title) return null;
  const dated = meaning.day || card.day || (meaning.time ? today : null);
  const time = meaning.time || (meaning.day && meaning.day !== card.day ? null : card.time) || null;
  // A clicked hour is a place in the day for something that takes place.
  const guessed = card.time && !soundsLikeReminder(card.text) ? 'event' : guessKind(card.text, meaning);
  const canBeEvent = Boolean(homeOfNew(state));
  const kind = canBeEvent ? card.chosenKind || guessed : 'reminder';
  const day = dated || (kind === 'event' ? today : null);
  return {
    ...meaning, title, day, time, kind, isSure: meaning.isSure || !meaning.title,
    endDay: kind === 'event' ? meaning.endDay : undefined, endTime: kind === 'event' ? meaning.endTime : undefined,
    isWithoutHome: guessed === 'event' && !canBeEvent,
  };
}

/** "Reminder · today 14:00", "Event · Friday 14:00–15:00". */
function understood(plan, today) {
  const dayName = plan.day ? shortDay(plan.day, today) : '';
  const day = /^(?:Today|Tomorrow|Yesterday)$/.test(dayName) ? dayName.toLowerCase() : dayName;
  const lasts = plan.endDay && plan.endDay > plan.day ? shortDay(plan.endDay, today) : '';
  let when = 'no date';
  if (plan.kind === 'event') {
    const until = plan.time ? plan.endTime || clockOf((minuteOf(plan.time) + 60) % 1440) : '';
    when = plan.time ? `${day} ${plan.time}–${lasts ? `${lasts} ` : ''}${until}` : lasts ? `${day} to ${lasts}, all day` : `${day}, all day`;
  } else if (plan.day) when = [day, plan.time].filter(Boolean).join(' ');
  return `${plan.kind === 'event' ? 'Event' : 'Reminder'} · ${when}`;
}

/** The calendar of an event, or where a reminder is kept. */
function goesTo(state, plan) {
  if (plan.kind === 'event') return `In ${homeOfNew(state).name}`;
  if (plan.isWithoutHome) return 'As a reminder: none of your calendars takes new events.';
  const to = state.taskApps?.newIn;
  if (!to || to.provider === 'counterphase') return 'In Counterphase';
  if (plan.repeat) return 'In Counterphase, because it repeats';
  return `In ${[to.label, to.list].filter(Boolean).join(' · ')}`;
}

function renderKindSwitch(state, card, plan) {
  const chosen = plan?.kind ?? card.chosenKind ?? (card.time && homeOfNew(state) ? 'event' : null);
  return `<div class="switch-tabs cal-kind" role="group" aria-label="Event or reminder">${['event', 'reminder'].map((kind) =>
    `<button type="button" data-action="line-kind" data-kind="${kind}" aria-pressed="${chosen === kind}"${kind === 'event' && !homeOfNew(state) ? ' disabled title="Connect a calendar to add events"' : ''}>${kind === 'event' ? 'Event' : 'Reminder'}</button>`).join('')}</div>`;
}

function renderAdd(state, card) {
  const plan = plannedOf(state, card);
  const { day: today } = civil(Date.now());
  const more = plan ? [plan.repeat ? describeRepeat(plan.repeat) : '', plan.place ? escapeHtml(plan.place) : ''].filter(Boolean).join(', ') : '';
  return `
    <form id="cal-line-form">
      <span class="field"><input id="cal-line" type="text" autocomplete="off" maxlength="300" aria-label="What, and when" placeholder="${card.day ? 'Lunch with Noor 12:30' : 'Dentist Friday 14:00'}" value="${escapeHtml(card.text || '')}">${renderMic()}</span>
      ${renderKindSwitch(state, card, plan)}
      <div class="cal-plan" aria-live="polite">${plan ? `
        <b>${escapeHtml(plan.title)}</b>
        <span class="cal-understood">${escapeHtml(understood(plan, today))}</span>
        ${more ? `<span>${more}</span>` : ''}
        <em>${escapeHtml(goesTo(state, plan))}</em>` : '<em>Choose Event or Reminder. A reminder can have a time.</em>'}</div>
      ${plan && !plan.isSure && !card.isAsked ? `<p class="cal-unsure">Is that right? Part of it was not clear.${homeOfNew(state) ? ` <button type="button" class="link" data-action="ask-about-line" ${card.isAsking ? 'disabled' : ''}>${card.isAsking ? 'Reading…' : 'Let your AI read it'}</button>` : ''}</p>` : ''}
      <footer><button type="submit" class="btn is-first tone-today" ${plan ? '' : 'disabled'}>Add</button>${btn('open-form', 'More')}</footer>
    </form>`;
}

// ---- The form ----

const option = (value, label, isChosen) => `<option value="${escapeHtml(String(value ?? ''))}" ${isChosen ? 'selected' : ''}>${escapeHtml(label)}</option>`;
const row = (label, html) => `<label class="cal-field"><span>${label}</span>${html}</label>`;
const input = (type, name, value, more = '') => `<input type="${type}" name="${name}" value="${escapeHtml(value ?? '')}" ${more}>`;

/** What the form starts with. @returns {any} */
export function fieldsOf(state, entry, plan = {}) {
  const { day: today, minute } = civil(Date.now());
  if (!entry) {
    const time = plan.time || clockOf(Math.min(1380, Math.ceil((minute + 1) / 60) * 60));
    const day = plan.day || today;
    const end = plan.endTime || clockOf((minuteOf(time) + 60) % 1440);
    return { title: plan.title || '', kind: plan.kind || (homeOfNew(state) ? 'event' : 'reminder'), allDay: plan.allDay ?? Boolean(plan.title && !plan.time), day, time, endDay: plan.endDay && plan.endDay > day ? plan.endDay : end < time && plan.time !== null ? addDays(day, plan.allDay ? 0 : 1) : day, endTime: end, place: plan.place || '', note: plan.note || '', repeat: plan.repeat || '', alert: state.calendar.settings.alert ?? null, calendar: homeOfNew(state)?.id, list: '' };
  }
  const { source } = entry;
  return {
    title: entry.title, kind: entry.kind, allDay: entry.from === null, day: entry.day || (entry.kind === 'reminder' ? '' : today), time: entry.from === null ? '09:00' : clockOf(entry.from), endDay: entry.lastDay || today,
    endTime: entry.to === null ? '10:00' : clockOf(entry.to), place: entry.place || '', note: source.note || '', repeat: entry.kind === 'reminder' ? source.repeat || '' : source.key ? 'keep' : '', alert: source.alert ?? null, calendar: source.calendar, list: source.list || '',
  };
}

function renderForm(state, card, entry) {
  const { fields } = card;
  const isEvent = fields.kind === 'event';
  const homes = homesOf(state);
  const isSeries = Boolean(entry?.source.key);
  const to = !entry && !isEvent && state.taskApps?.newIn?.provider !== 'counterphase' ? state.taskApps?.newIn : null;
  const custom = fields.repeat && fields.repeat !== 'keep' && !REPEATS.some(({ id }) => id === fields.repeat) ? [{ id: fields.repeat, label: describeRepeat(fields.repeat) }] : [];
  const alerts = ALERTS.some(([id]) => id === fields.alert) ? ALERTS : [...ALERTS, [fields.alert, `${fields.alert} minutes before`]];
  return `
    <form id="cal-form" class="cal-form">
      <span class="field"><input id="cal-form-title" type="text" name="title" value="${escapeHtml(fields.title)}" aria-label="Name" placeholder="Name" maxlength="300" required autocomplete="off">${renderMic()}</span>
      ${!entry && homes.length ? `<div class="switch-tabs" role="group" aria-label="What to add">${['event', 'reminder'].map((kind) => `<button type="button" data-action="form-kind" data-kind="${kind}" aria-pressed="${fields.kind === kind}">${kind === 'event' ? 'Event' : 'Reminder'}</button>`).join('')}</div>` : ''}
      ${row(isEvent ? 'All day' : 'Any time', `<input type="checkbox" name="allDay" data-action="form-all-day" ${fields.allDay ? 'checked' : ''}>`)}
      ${row(isEvent ? 'Starts' : 'When', `<span>${input('date', 'day', fields.day, `data-action="form-start" ${isEvent ? 'required' : ''}`)}${fields.allDay ? '' : input('time', 'time', fields.time, 'data-action="form-start" aria-label="Start time" required')}</span>`)}
      ${isEvent ? row('Ends', `<span>${input('date', 'endDay', fields.endDay, 'required')}${fields.allDay ? '' : input('time', 'endTime', fields.endTime, 'aria-label="End time" required')}</span>`) : ''}
      ${isEvent ? row('Where', withMic(input('text', 'place', fields.place, 'id="cal-form-place" aria-label="Where" maxlength="300" autocomplete="off"'))) : ''}
      ${row('Repeats', `<select name="repeat">${[...(isSeries ? [{ id: 'keep', label: 'As it does now' }] : []), ...custom, ...REPEATS].map(({ id, label }) => option(id, label, id === fields.repeat)).join('')}</select>`)}
      ${isEvent ? row('Alert', `<select name="alert">${alerts.map(([id, label]) => option(id, label, id === fields.alert)).join('')}</select>`) : to ? row('Kept in', `<span class="setting-note">${escapeHtml([to.label, to.list].filter(Boolean).join(' · '))}. One that repeats stays in Counterphase.</span>`) : row('List', `${input('text', 'list', fields.list, 'list="cal-lists" placeholder="Reminders" maxlength="60" autocomplete="off"')}<datalist id="cal-lists">${(state.reminders?.lists || []).map(({ name }) => `<option value="${escapeHtml(name)}"></option>`).join('')}</datalist>`)}
      ${isEvent && !entry && homes.length > 1 ? row('Calendar', `<select name="calendar">${homes.map(({ id, name }) => option(id, name, id === fields.calendar)).join('')}</select>`) : ''}
      ${card.isNoteCut ? '' : row('Note', withMic(`<textarea id="cal-form-note" name="note" rows="2" maxlength="8000" aria-label="Note">${escapeHtml(fields.note)}</textarea>`))}
      ${isSeries ? `<fieldset class="cal-scope"><legend>Change</legend><label><input type="radio" name="scope" value="one" checked> Only this one</label><label><input type="radio" name="scope" value="all"> The whole series</label></fieldset>` : ''}
      <footer><button type="submit" class="btn is-first tone-today">${entry ? 'Save' : 'Add'}</button>${btn('close-card', 'Cancel')}</footer>
    </form>`;
}
