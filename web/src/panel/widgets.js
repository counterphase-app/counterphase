import { renderAge } from '../shared/series.js';
import { seasonMark, seasonWords } from '../shared/season.js';
import { renderNowPlaying } from '../player/views.js';
import { mediaInProgress, progressLabel, shareDone } from '../places/saved/inProgress.js';
import { chosenSections } from '../frame/placeList.js';
import { eventTime } from '../places/mail/views.js';
import { escapeHtml, formatTime } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { renderField } from '../shared/parts.js';
import { renderAiWidget } from './aiUsage.js';
import { renderBonsai } from './bonsai/views.js';
import { entriesOf, onDay } from '../places/calendar/entries.js';
import { civil, clockOf, shortDay } from '../places/calendar/days.js';
import { renderTick } from '../places/calendar/parts.js';
import { renderCompactTaskRow, todayAndOverdueTasks } from '../places/taskApps/views.js';
import { renderQuickNotes } from './quickNotes.js';
import { findRelated } from './related.js';
import { renderProgressWidget } from '../places/progress/widget.js';
import { renderTasksWidget } from '../places/work/views.js';
import { renderClocks, renderCountdowns, renderWeather } from './dayWidgets.js';
import { weatherPlaceTitle } from './weatherSummary.js';

/**
 * What the panel can hold. `render` answers its HTML, or nothing when there is nothing to show now. A widget without
 * content stays away from the panel, and the person can always add it again from the list at the end.
 * `setting` is where its content is chosen, on the server only.
 * @type {readonly { id: string, title: string | ((state: any) => string), name?: string, icon: string, tone: string, size?: string, setting?: string, render: (state: any) => string }[]}
 */
export const WIDGETS = Object.freeze([
  { id: 'playing', title: 'Now playing', icon: 'podcast', tone: 'voice', render: state => renderNowPlaying(state, { inGlance: true }) },
  { id: 'deliveries', title: 'Deliveries', icon: 'parcel', tone: 'saved', render: renderDeliveries },
  { id: 'pinned', title: 'Pinned', icon: 'pin', tone: 'saved', render: renderPinned },
  { id: 'next', title: 'Up next', icon: 'calendar', tone: 'today', render: renderUpNext },
  { id: 'tasks', title: 'Reminders', icon: 'check', tone: 'today', render: renderReminders },
  { id: 'related', title: 'Related', icon: 'link', tone: 'voice', render: renderRelated },
  { id: 'month', title: 'Calendar', icon: 'calendar', tone: 'today', render: renderMonth },
  { id: 'weather', name: 'Weather', title: (state) => weatherPlaceTitle(state, 'Weather'), size: 'Small', icon: 'cloud', tone: 'saved', setting: 'modules.weather', render: renderWeather },
  { id: 'bonsai', title: 'Bonsai', icon: 'leaf', tone: 'green', setting: 'modules.tree', render: renderBonsai },
  { id: 'clocks', title: 'World clocks', size: 'Small', icon: 'clock', tone: 'voice', setting: 'modules.clocks', render: renderClocks },
  { id: 'countdowns', title: 'Countdown', icon: 'hourglass', tone: 'voice', setting: 'modules.countdowns', render: renderCountdowns },
  { id: 'continue', title: 'Continue', icon: 'resume', tone: 'world', render: renderContinue },
  { id: 'note', title: 'Quick note', icon: 'note', tone: 'saved', render: renderQuickNote },
  { id: 'progress', title: 'Projects', icon: 'projects', tone: 'agents', render: renderProgressWidget },
  { id: 'ai', title: 'Your AI', icon: 'brief', tone: 'voice', render: renderAiWidget },
]);

/** Projects is put away for now (docs/DEFERRED.md): its widget would show nothing, so it cannot be added. */
const PUT_AWAY = new Set(['progress']);

/** Some sections only work with the server. */
export const widgetsFor = (state) => WIDGETS.filter(({ id, setting }) => !PUT_AWAY.has(id) && (!setting || state.server?.brief));

const hasCalendar = (state) => state.places?.some(({ id }) => id === 'calendar');

/**
 * What a widget says while it has nothing to show: what will appear there, and how to get it (Test 7, B9).
 * @type {Record<string, (state: any) => { text: string, setting?: string, section?: string, label?: string }>}
 */
const EMPTY = {
  playing: () => ({ text: 'What you play shows here.' }),
  deliveries: () => ({ text: 'Parcels on their way show here. They are found in your delivery mails.' }),
  pinned: () => ({ text: 'What you pin shows here. Pin an item from its ··· menu.' }),
  next: (state) => (hasCalendar(state) ? { text: 'Your next two events show here.' }
    : { text: 'Your next two events show here once a calendar is connected.', setting: 'mail.accounts', label: 'Connect in Settings' }),
  tasks: () => ({ text: 'Reminders that are due soon show here.', section: 'event', label: 'Add one in Agenda' }),
  related: () => ({ text: 'Other mails and stories about the item you open show here.' }),
  month: () => ({ text: 'Your month shows here once a calendar is connected.', setting: 'mail.accounts', label: 'Connect in Settings' }),
  weather: () => ({ text: 'The weather for a place you choose shows here.', setting: 'modules.weather', label: 'Set up in Settings' }),
  bonsai: () => ({ text: 'A small tree that grows while you read and finish things.', setting: 'modules.tree', label: 'Set up in Settings' }),
  clocks: () => ({ text: 'The time in other cities shows here.', inline: 'clocks', label: 'Add a city' }),
  countdowns: () => ({ text: 'The days until something show here.', inline: 'countdowns', label: 'Add a day' }),
  continue: () => ({ text: 'Podcasts and videos you started show here, so you can carry on.' }),
  note: () => ({ text: 'Notes are switched off. Switch them on to jot things down here.', setting: 'modules.list', label: 'Switch on in Settings' }),
  ai: () => ({ text: 'What your AI used today shows here.', setting: 'ai.use', label: 'Set up in Settings' }),
};

export function renderWidgetEmpty(state, id) {
  const { text, setting, section, inline, label } = EMPTY[id]?.(state) || { text: 'Nothing to show yet.' };
  const action = state.isReadOnly ? ''
    : inline ? `<button type="button" class="b" data-action="widget-inline-open" data-id="${escapeHtml(inline)}">${escapeHtml(label)}</button>`
    : setting ? `<button type="button" class="b" data-action="open-setting" data-id="${escapeHtml(setting)}">${escapeHtml(label)}</button>`
    : section ? `<button type="button" class="b" data-action="nav" data-section="${escapeHtml(section)}">${escapeHtml(label)}</button>` : '';
  return `<div class="glance-empty-state"><p class="sm mute">${escapeHtml(text)}</p>${action}</div>`;
}

const row = ({ id, icon, tone, title, sub, at, words = '', progress }) => `
  <button type="button" class="mini-row" data-action="select-item" data-id="${escapeHtml(id)}">
    <span class="tile tone-${tone}">${iconSvg(icon, 14)}</span>
    <span><b>${escapeHtml(title)}</b><em>${[escapeHtml(sub || ''), at || escapeHtml(words)].filter(Boolean).join(' · ')}</em>${progress ? `<progress max="1" value="${progress.toFixed(3)}" aria-label="Played"></progress>` : ''}</span>
  </button>`;

const events = (state) => state.items.filter((item) => item.kind === 'event' && item.status !== 'done' && Number.isFinite(item.extra?.startsAt)).sort((a, b) => a.extra.startsAt - b.extra.startsAt);

/** The next two events from the connected calendar. */
function renderUpNext(state) {
  const now = Date.now();
  const next = events(state).filter(({ extra }) => (extra.endsAt ?? extra.startsAt) > now).slice(0, 2);
  return next.length ? `<div class="box">${next.map(item => row({ id: item.id, icon: 'calendar', tone: 'today', title: item.title, sub: eventTime(item) })).join('')}</div>` : '';
}

function renderReminders(state) {
  if (!state.isServerMode || !state.calendar) return renderTasksWidget(state);
  const today = civil(Date.now()).day;
  const entries = state.reminders ? entriesOf(state).filter(entry => entry.kind === 'reminder' && !entry.isDone).slice(0, 3) : [];
  const own = entries.map(entry => `<div class="glance-reminder">${state.isReadOnly ? '' : renderTick(entry, state)}
    <span><strong>${escapeHtml(entry.title)}</strong><small>${escapeHtml([entry.day ? shortDay(entry.day, today) : '', entry.from === null ? '' : clockOf(entry.from)].filter(Boolean).join(' · '))}</small></span>
  </div>`).join('');
  const external = todayAndOverdueTasks(state).slice(0, 3)
    .map((task) => renderCompactTaskRow(task, { readOnly: state.isReadOnly, compact: true })).join('');
  return (own + external) || renderTasksWidget(state);
}

function renderDeliveries(state) {
  const deliveries = state.calendar ? entriesOf(state).filter(entry => entry.kind === 'parcel').slice(0, 3) : [];
  const count = state.server?.tracking?.counts?.arriving;
  if (!deliveries.length && !count) return '';
  return `<button type="button" class="mini-row" data-action="open-panel" data-tab="tracking">
    <span class="tile tone-saved">${iconSvg('parcel', 14)}</span><span>${deliveries.length
      ? deliveries.map(entry => `<b>${escapeHtml(entry.title)}</b><em>${escapeHtml(entry.day ? shortDay(entry.day, civil(Date.now()).day) : '')}</em>`).join('')
      : `<b>${Number(count)} arriving</b>`}</span>
  </button>`;
}

function renderPinned(state) {
  return state.items.filter(item => item.pinned && !item.hiddenBy).slice(0, 3)
    .map(item => row({ id: item.id, icon: item.kind, tone: 'saved', title: item.title, sub: item.sourceLabel, words: eventTime(item), at: eventTime(item) ? '' : renderAge(item, 'short') })).join('');
}

/** Other reports of the same event, the same sender, or the same subject. */
function renderRelated(state) {
  const item = state.selectedItem;
  if (!item || state.section === 'settings' || (state.section === 'today' && !state.mobileDetailOpen)) return '';
  const others = findRelated(state.items, item);
  if (!others.length) return '';
  return `<div class="box">${others.map((other) => row({ id: other.id, icon: other.kind, tone: other.kind === 'mail' ? 'mail' : 'world', title: other.title, sub: other.sourceLabel, words: eventTime(other) || other.timestampLabel, at: eventTime(other) ? '' : renderAge(other, 'short') })).join('')}</div>`;
}

function renderMonth(state) {
  if (!state.places.some(({ id }) => id === 'calendar')) return '';
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const busy = new Map();
  const two = (number) => String(number).padStart(2, '0');
  // The calendar knows the whole month. Before it is read, and in the demo, the items of the coming days are enough.
  const isRead = Boolean(state.calendar?.loaded);
  for (let day = 1; isRead && day <= days; day += 1) {
    const count = onDay(entriesOf(state), `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(day)}`).filter(({ isDone }) => !isDone).length;
    if (count) busy.set(day, count);
  }
  for (const { extra } of isRead ? [] : events(state)) {
    const start = new Date(extra.startsAt);
    if (start.getMonth() === now.getMonth() && start.getFullYear() === now.getFullYear()) busy.set(start.getDate(), (busy.get(start.getDate()) || 0) + 1);
  }
  const cells = [...Array((first.getDay() + 6) % 7).fill('<span></span>')];
  const special = [];
  for (let day = 1; day <= days; day += 1) {
    const look = [day === now.getDate() ? 'is-today' : day < now.getDate() ? 'is-past' : '', busy.has(day) ? 'is-busy' : ''].join(' ').trim();
    const label = busy.has(day) ? ` title="${busy.get(day)} ${isRead ? 'planned' : busy.get(day) === 1 ? 'event' : 'events'}"` : '';
    const when = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(day)}`;
    const mark = seasonMark(state, when);
    if (mark) special.push(`${day}${seasonWords(state, when)}`);
    // The mark names the day itself, so the count is not said over it.
    cells.push(`<span class="${look}"${mark ? '' : label}>${day}${mark}</span>`);
  }
  return `<h3 class="glance-month">${now.toLocaleDateString('en-GB', { month: 'long' })}</h3><button type="button" class="box month" data-action="nav" data-section="event" aria-label="Open Calendar${special.map((one) => `. ${one}`).join('')}">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((name) => `<em>${name}</em>`).join('')}${cells.join('')}</button>${renderUpNext(state)}`;
}

function renderContinue(state) {
  const started = mediaInProgress(state.items).slice(0, 3);
  if (!started.length) return '';
  return `<div class="box">${started.map((item) => {
    const left = progressLabel(item);
    return row({ id: item.id, icon: item.kind, tone: 'world', title: item.title, sub: left ? `Resume · ${left}` : 'Resume', at: renderAge(item, 'short'), progress: shareDone(item) || 0 });
  }).join('')}</div>`;
}

function renderQuickNote(state) {
  if (state.isReadOnly || !(state.isServerMode ? chosenSections(state, true).includes('note') : state.places.some(({ sections }) => sections.includes('note')))) return '';
  const linked = state.section === 'saved'
    ? state.items.filter((item) => item.kind !== 'note' && typeof item.userNote === 'string' && item.userNote.trim()).slice(0, 4)
    : [];
  return `
    ${linked.length ? `<div class="box saved-notes-box">${linked.map((item) => `
      <button type="button" class="saved-note-row" data-action="select-item" data-id="${escapeHtml(item.id)}">
        <span class="saved-note-body">${escapeHtml(item.userNote.trim())}</span>
        <span class="saved-note-from">${iconSvg('note', 12)}<span>${escapeHtml(item.title)}</span></span>
      </button>`).join('')}</div>` : ''}
    <form id="quick-note-form" class="quick-note">
      ${renderField({ id: 'quick-note', label: 'Quick note', hint: 'Jot something down', rows: 2, name: 'body', draft: 'quick-note:body' })}
      <div class="quick-note-foot"><button type="submit" class="link">Save</button></div>
    </form>
    ${renderQuickNotes(state)}`;
}
