import { escapeHtml } from '../shared/html.js';

function renderEvent({ time, title, detail, problem, next, id, actions, picked, look = '', lead = '', season }) {
  if (season) return `<p class="season-row">${escapeHtml([time, detail, title].filter(Boolean).join(' · '))}</p>`;
  if (id) return `<div class="ev cal-row${next ? ' now' : ''}${picked ? ' is-picked' : ''}${look ? ` ${escapeHtml(look)}` : ''}" data-key="agenda-${escapeHtml(id)}" data-id="${escapeHtml(id)}">
<i>${escapeHtml(time)}</i>${lead}<button type="button" class="agenda-entry cal-row-open" data-action="open-entry" data-id="${escapeHtml(id)}"><span class="cal-text"><b>${escapeHtml(title)}</b>${detail ? `<span class="sm mute">${escapeHtml(detail)}</span>` : ''}${problem ? `<span class="rm-problem" role="alert">${escapeHtml(problem)}</span>` : ''}</span></button>${actions || ''}</div>`;
  return `<div class="ev ${next ? 'now' : ''}"><i>${escapeHtml(time)}</i>
<div><b>${escapeHtml(title)}</b>${detail ? `
<div class="sm mute">${escapeHtml(detail)}</div>` : ''}</div></div>`;
}

function renderDay({ title, dates, events }, index) {
  const style = index === 0 ? ' style="border: 0px; padding-top: 2px;"' : '';
  const entries = events.length
    ? `<div>${events.map(renderEvent).join('\n')}</div>`
    : '<div class="mute" style="padding: 5px 0px;">Nothing planned.</div>';
  return `<div class="dy"${style}>
<div><b>${escapeHtml(title)}</b>
<div class="sm mute">${escapeHtml(dates)}</div></div>
${entries}</div>`;
}

function renderAllDayLink({ title, end, id, look = '' }) {
  return `<button type="button" data-action="open-entry" data-id="${escapeHtml(id)}">${look ? `<i class="calbar ${escapeHtml(look)}" aria-hidden="true"></i>` : ''}<b>${escapeHtml(title)}</b>, until ${escapeHtml(end)}</button>`;
}

function renderAllDay({ title, end, id, look }) {
  if (id) return `<div class="sp">${renderAllDayLink({ title, end, id, look })}</div>`;
  return `<div class="sp"><span class="c-podcast"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 5h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM4 10h16M8 3v4M16 3v4"></path></svg></span><span><b style="font-weight: 600;">${escapeHtml(title)}</b>, until ${escapeHtml(end)}</span></div>`;
}

export function renderDesignAgenda({ allDay, today, later, controls, notices, dayTitle = 'Today', dayDate, overdue, overdueTools = '', undated, afterToday = '' }) {
  return `<main class="page">
<div class="ag sc${controls ? ' cal-agenda' : ''}">
<div class="agin">
${controls ?? `<div class="row">
<h1 class="lh" style="margin-right: auto;">Agenda</h1>
<button class="b p" data-action="add-entry">Add</button></div>`}
${notices || ''}${allDay.length > 1 && allDay.every(entry => entry.id)
  ? `<div class="sp">${allDay.map(renderAllDayLink).join(' · ')}</div>`
  : allDay.map(renderAllDay).join('\n')}
<div class="ag2">
<section>
<h2${controls ? ' id="agenda-current"' : ''} style="font-size: 20px; font-weight: 600; letter-spacing: -0.02em; margin-bottom: 8px;">${escapeHtml(dayTitle)}${dayDate ? ` <span class="sr-only">${escapeHtml(dayDate)}</span>` : ''}</h2>
${controls ? `<div>${today.map(renderEvent).join('\n') || '<p class="cal-none">Nothing planned.</p>'}</div>` : today.map(renderEvent).join('\n')}${overdue?.length ? `<h2 id="agenda-overdue">Overdue</h2>${overdueTools}<div>${overdue.map(renderEvent).join('\n')}</div>` : ''}${afterToday}</section>
<section>
${later.length && controls ? `<h2 id="agenda-upcoming" class="sr-only">Upcoming</h2><div>${later.map(renderDay).join('\n\n')}</div>` : later.map(renderDay).join('\n\n')}
${undated?.length ? `<h2 id="agenda-undated">No date</h2><div>${undated.map(renderEvent).join('\n')}</div>` : ''}</section></div></div></div></main>`;
}
