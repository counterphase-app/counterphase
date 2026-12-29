import { withMic } from '../shared/dictation/mic.js';
import { entriesOf, onDay } from '../places/calendar/entries.js';
import { civil, clockOf, named, shortDay } from '../places/calendar/days.js';
import { opens } from '../places/calendar/parts.js';
import { clockRows, currentWeather, renderClocks, renderCountdowns, renderWeatherRich } from '../panel/dayWidgets.js';
import { temperatureStyle, weatherIcon, weatherSky } from '../panel/weatherColour.js';
import { hasRichForecast, weatherPlaceTitle } from '../panel/weatherSummary.js';
import { renderQuickNotes } from '../panel/quickNotes.js';
import { renderLearningRow } from '../panel/learningRow.js';
import { renderWidgetEmpty, widgetsFor } from '../panel/widgets.js';
import { hasConnectedTaskApp, renderCompactTaskRow, todayAndOverdueTasks } from '../places/taskApps/views.js';
import { isDueNow } from '../places/reminders/record.js';
import { renderAddLine, renderAllToday, renderRowMenu, renderRowProblem } from '../places/reminders/views.js';
import { hasVideoPlayer, renderNowPlaying } from '../player/views.js';
import { mediaInProgress, progressLabel, shareDone } from '../places/saved/inProgress.js';
import { chosenSections } from '../frame/placeList.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { identityOf } from '../shared/identity.js';

/** "Today · 14:00", "Tomorrow", "Until Tue 29 Dec" for something already under way: never a raw 2026-12-18. */
function when(entry, today) {
  if (entry.day < today && entry.lastDay >= today) return `Until ${named(entry.lastDay, { weekday: 'short', day: 'numeric', month: 'short' })}`;
  return [entry.day ? shortDay(entry.day, today) : '', entry.from === null ? '' : clockOf(entry.from)].filter(Boolean).join(' · ');
}

function calendar(state, entries, now) {
  if (!state.places.some(({ id }) => id === 'calendar')) return '';
  const month = new Date(now.getFullYear(), now.getMonth(), 1);
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const today = civil(now.getTime()).day;
  const days = Array.from({ length: last }, (_, index) => {
    const number = index + 1;
    const date = civil(new Date(now.getFullYear(), now.getMonth(), number).getTime()).day;
    const busy = onDay(entries, date).some(entry => !entry.isDone);
    return `<span class="dd${date === today ? ' on' : ''}${busy ? ' ev1' : ''}">${number}</span>`;
  });
  const padding = '<span class="dd"></span>'.repeat((month.getDay() + 6) % 7);
  const weekdays = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(day => `<span class="mute">${day}</span>`).join('');
  const next = entries.filter(entry => entry.kind === 'event' && (entry.from === null ? entry.lastDay >= today : entry.source.end > now)).slice(0, 2);
  return `<div style="font-weight: 600; margin-bottom: 4px;">${now.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</div>
<button class="mc" data-action="nav" data-section="event" aria-label="Open Calendar">${weekdays}${padding}${days.join('')}</button>
${next.length ? `<div style="margin-top: 8px; border-top: 1px solid var(--line); padding-top: 6px;">${next.map(entry =>
    `<button class="ln glance-event tone-${escapeHtml(entry.tone || 'today')}" ${opens(entry)}><i class="calbar" aria-hidden="true"></i><span><b>${escapeHtml(entry.title)}</b><span class="sm mute">${escapeHtml(when(entry, today))}</span></span></button>`
  ).join('')}</div>` : ''}`;
}

function reminders(state, entries) {
  const today = civil(Date.now()).day;
  // One whose time has come stands first.
  const open = entries.filter(entry => entry.kind === 'reminder' && !entry.isDone)
    .sort((a, b) => Number(isDueNow(b.source)) - Number(isDueNow(a.source)));
  const own = open.slice(0, 3).map(entry => {
    const detail = isDueNow(entry.source) ? `Due now · ${clockOf(entry.from)}` : entry.day && entry.day < today
      ? `Was due ${shortDay(entry.day, today)}` : when(entry, today);
    const body = `<span>${escapeHtml(entry.title)}${detail ? `<span class="sm mute" style="display: block;">${escapeHtml(detail)}</span>` : ''}</span>`;
    return state.isReadOnly ? `<div class="ck">${body}</div>` :
      `<div class="rm-row" data-key="glance-rem-${escapeHtml(entry.id)}"><button class="ck idr-${identityOf(entry.source?.list || 'Reminders')}" data-action="tick-reminder" data-id="${escapeHtml(entry.id)}" aria-label="Done: ${escapeHtml(entry.title)}"><span class="bx1"></span>${body}</button>${renderRowMenu(entry.id, entry.title)}${renderRowProblem(state, entry.id)}</div>`;
  }).join('');
  const external = todayAndOverdueTasks(state).slice(0, 3).map((task) => {
    const row = renderCompactTaskRow(task, { readOnly: state.isReadOnly, compact: true });
    return state.isReadOnly ? row : `<div class="rm-row" data-key="glance-rem-${escapeHtml(task.id)}">${row}${renderRowMenu(task.id, task.title)}${renderRowProblem(state, task.id)}</div>`;
  }).join('');
  // The line to add one is there for a person who uses reminders, also when none is open.
  const usesThem = own || external || hasConnectedTaskApp(state) || state.reminders?.open.length || state.reminders?.done.length;
  const canAdd = !state.isReadOnly && state.isServerMode && state.reminders && usesThem;
  return `${own || external ? renderAllToday(state) : ''}${own}${external}${canAdd ? renderAddLine() : ''}`;
}

function quickNote(state) {
  if (state.isReadOnly || !chosenSections(state, true).includes('note')) return '';
  return `<form id="quick-note-form">
${withMic(`<textarea id="quick-note" rows="2" name="body" aria-label="Quick note" placeholder="Jot something down" data-draft="quick-note:body" style="border: 0px; padding: 0px; background: transparent; min-height: 46px;"></textarea>`)}
<div class="row"><button class="b" type="submit">Save</button></div></form>${renderQuickNotes(state)}`;
}

/** The folded weather card still says the weather, in one line on its sky. */
function weatherLine(state) {
  const now = currentWeather(state);
  return now ? `<span class="wx-line">${weatherIcon(now, 16)}<b>${escapeHtml(now.degrees)}</b><span>${escapeHtml(now.name)}</span></span>` : '';
}

function weather(state) {
  const rich = renderWeatherRich(state);
  if (rich) return rich;
  const now = currentWeather(state);
  return now ? `<div${temperatureStyle(now.celsius)} class="big1">${escapeHtml(now.degrees)}</div><div class="sm mute">${escapeHtml(now.name)}</div>` : '';
}

function clocks(state) {
  return renderClocks(state);
}

function countdowns(state) {
  return renderCountdowns(state);
}

function deliveries(state, entries) {
  const parcels = entries.filter(entry => entry.kind === 'parcel' && entry.day >= civil(Date.now()).day).slice(0, 3);
  const count = Number(state.server.tracking?.counts?.arriving) || 0;
  if (!parcels.length && !count) return '';
  return `<button class="ln" data-action="open-panel" data-tab="tracking"><span>
${parcels.length ? parcels.map(entry => `<b>${escapeHtml(entry.title)}</b><span class="sm mute">${escapeHtml(shortDay(entry.day, civil(Date.now()).day))}</span>`).join('')
    : `<b>${count} arriving</b>`}</span></button>`;
}

function continuePlaying(state) {
  const started = mediaInProgress(state.items).slice(0, 3);
  if (!started.length) return '';
  return started.map((item) => {
    const share = shareDone(item);
    const pct = share !== null ? Math.max(2, Math.min(99, Math.round(share * 100))) : 0;
    const left = progressLabel(item);
    const sub = [item.sourceLabel, left ? `Resume · ${left}` : 'Resume'].filter(Boolean).join(' · ');
    return `<button type="button" class="ln" data-action="resume-item" data-id="${escapeHtml(item.id)}">${iconSvg(item.kind === 'video' ? 'video' : 'podcast', 16)}<span class="glance-continue-row"><b dir="auto">${escapeHtml(item.title)}</b><span class="sm mute">${escapeHtml(sub)}</span>${share !== null ? `<span class="prg"><i style="width: ${pct}%;"></i></span>` : ''}</span></button>`;
  }).join('');
}

export function designGlanceWidgets(state) {
  const { order, folded, editing, widgetOptions = {} } = state.panel;
  const available = widgetsFor(state);
  const entries = state.calendar ? entriesOf(state) : [];
  const priority = ['playing', 'continue', 'month', 'tasks'];
  // Now playing leads Glance while something plays, and Continue shows top in-progress items when any exist.
  let shown = editing || order.includes('playing') ? order : ['playing', ...order];
  if (!editing && !shown.includes('continue') && widgetOptions.continue?.visibility !== 'Off' && mediaInProgress(state.items).length) {
    shown = [...shown, 'continue'];
  }
  const ids = editing ? order : [...priority.filter(id => shown.includes(id)), ...shown.filter(id => !priority.includes(id))];
  const cards = ids.map(id => {
    const widget = available.find(option => option.id === id);
    if (!widget) return '';
    const options = widgetOptions[id] || {};
    const isFolded = folded.includes(id);
    const defaultTitle = typeof widget.title === 'function' ? widget.title(state) : widget.title;
    const title = id === 'weather' ? weatherPlaceTitle(state, defaultTitle) : defaultTitle;
    const render = {
      playing: () => renderNowPlaying(state, { inGlance: true }),
      continue: () => continuePlaying(state),
      month: () => calendar(state, entries, new Date()),
      tasks: () => reminders(state, entries),
      note: () => quickNote(state),
      weather: () => weather(state),
      clocks: () => clocks(state),
      countdowns: () => countdowns(state),
      deliveries: () => deliveries(state, entries),
    }[id];
    const designed = render?.() || '';
    const fallback = !render || ['tasks', 'weather'].includes(id);
    const html = options.visibility === 'Off' && !(id === 'playing' && hasVideoPlayer(state)) ? '' : designed || (fallback ? widget.render(state) : '');
    // A widget the person keeps (one they added is Always) says what will appear there rather than vanish (Test 7, B9).
    const empty = !html && (editing || options.visibility === 'Always') ? renderWidgetEmpty(state, id) : '';
    if (!html && !empty) return '';
    // The whole head opens and closes it, not only the arrow. Small widgets span full width until they have compact content.
    // Weather with an expanded forecast takes full widget width by default so the hourly strip and tomorrow fit cleanly.
    const defaultSize = id === 'weather' && hasRichForecast(state.server?.brief?.weather) ? 'Wide' : widget.size;
    const isInlineOpen = state.panel.inlineWidget === id;
    const hasCompactContent = id === 'clocks' ? clockRows(state).length > 0 : Boolean(designed);
    const isSmall = !isInlineOpen && (options.size || defaultSize) === 'Small' && hasCompactContent;
    const sky = id === 'weather' && html ? weatherSky(state.server?.brief?.weather, { isOn: state.server?.brief?.choices?.weatherColour !== false }) : '';
    const showMenu = editing || (!state.isReadOnly && (id === 'clocks' || id === 'countdowns'));
    return `<section class="wd widget ${isSmall ? 's' : 'w'}${isFolded ? ' is-folded' : ''}" data-widget="${id}"${sky ? ` data-sky="${sky}"` : ''} data-key="widget-${id}" draggable="${editing}">
<div class="wh" data-action="fold-widget" data-id="${id}"><span>${escapeHtml(title)}</span>${sky && isFolded ? weatherLine(state) : ''}<button class="ib" data-action="fold-widget" data-id="${id}" aria-expanded="${!isFolded}" aria-label="${isFolded ? 'Unfold' : 'Fold'} ${escapeHtml(title)}">${iconSvg('down', 16)}</button>
${showMenu ? `<button class="ib" data-action="open-menu" data-menu="widget" data-id="${id}" aria-haspopup="menu" aria-label="Change ${escapeHtml(title)}">${iconSvg('dots', 15)}</button>` : ''}</div>
${isFolded ? '' : html ? `<div class="wb${designed ? '' : ' retained-ui'}">${html}</div>` : `<div class="wb">${empty}</div>`}</section>`;
  });
  // Under Your AI, else at the end, so that nothing above it moves.
  const at = ids.indexOf('ai');
  cards.splice(at < 0 ? cards.length : at + 1, 0, renderLearningRow(state));
  return cards.join('');
}
