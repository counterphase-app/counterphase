import { renderList } from './rows.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';


export function renderProfileMenu({
  initials,
  label,
  detail,
  heading,
  selected,
  buttonLabel2,
  selected2,
  buttonLabel3,
  selected3,
  buttonLabel4,
  selected4,
  buttonLabel5,
  interactive = false,
}) {
  const entry = index => interactive ? ` data-index="${index}" role="menuitem"` : '';
  const theme = (index, selected) => interactive ? ` data-index="${index}" role="menuitemradio" aria-checked="${Boolean(selected)}"` : '';
  return `<div class="menu"${interactive ? '' : ' role="dialog" aria-label="Your menu"'}>
<div class="row menu-who"><div>${label ? `<b style="font-weight: 600;">${escapeHtml(label)}</b>` : ''}
<div class="sm mute">${escapeHtml(detail)}</div></div></div>
<div>
<button class="opt"${entry(0)}><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6z"></path></svg>Settings</button>
<button class="opt"${entry(1)}><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 4h10v16l-5-4-5 4z"></path></svg>Library</button>
<button class="opt"${entry(2)}><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 4h16v5H4zM5 9v11h14V9M10 13h4"></path></svg>Archive</button></div>
<section>
<h3>${escapeHtml(heading)}</h3>
<div class="pals"${interactive ? ' role="group" aria-label="Theme"' : ''}>
<button class="${selected ? "opt on" : "opt "}"${theme(3, selected)}><span class="sw"><i style="background: rgb(255, 255, 255);"></i><i style="background: rgb(13, 13, 13);"></i><i style="background: rgb(109, 58, 209);"></i></span>${escapeHtml(buttonLabel2)}</button>
<button class="${selected2 ? "opt on" : "opt "}"${theme(4, selected2)}><span class="sw"><i style="background: rgb(237, 241, 242);"></i><i style="background: rgb(23, 51, 59);"></i><i style="background: rgb(98, 49, 196);"></i></span>${escapeHtml(buttonLabel3)}</button>
<button class="${selected3 ? "opt on" : "opt "}"${theme(5, selected3)}><span class="sw"><i style="background: rgb(15, 15, 15);"></i><i style="background: rgb(243, 243, 243);"></i><i style="background: rgb(187, 161, 255);"></i></span>${escapeHtml(buttonLabel4)}</button>
<button class="${selected4 ? "opt on" : "opt "}"${theme(6, selected4)}><span class="sw"><i style="background: rgb(14, 26, 32);"></i><i style="background: rgb(220, 235, 239);"></i><i style="background: rgb(192, 169, 255);"></i></span>${escapeHtml(buttonLabel5)}</button></div></section></div>`;
}

export function renderCalendarWidget({
  text,
  detail,
  detail2,
  detail3,
  detail4,
  detail5,
  detail6,
  detail7,
  text2,
  text3,
  text4,
  text5,
  text6,
  text7,
  text8,
  text9,
  text10,
  text11,
  text12,
  text13,
  text14,
  text15,
  text16,
  text17,
  text18,
  text19,
  text20,
  text21,
  text22,
  text23,
  text24,
  text25,
  text26,
  text27,
  text28,
  text29,
  text30,
  text31,
  text32,
  label,
  detail8,
  label2,
  detail9,
}) {
  return `<section class="wd w" draggable="true">
<div class="wh"><span>Calendar</span>
<button class="ib" aria-label="Fold Calendar"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 10l5 5 5-5"></path></svg></button></div>
<div class="wb">
<div style="font-weight: 600; margin-bottom: 4px;">${escapeHtml(text)}</div>
<div class="mc"><span class="mute">${escapeHtml(detail)}</span><span class="mute">${escapeHtml(detail2)}</span><span class="mute">${escapeHtml(detail3)}</span><span class="mute">${escapeHtml(detail4)}</span><span class="mute">${escapeHtml(detail5)}</span><span class="mute">${escapeHtml(detail6)}</span><span class="mute">${escapeHtml(detail7)}</span><span class="dd"></span><span class="dd"></span><span class="dd"></span><span class="dd"></span><span class="dd">${escapeHtml(text2)}</span><span class="dd">${escapeHtml(text3)}</span><span class="dd">${escapeHtml(text4)}</span><span class="dd">${escapeHtml(text5)}</span><span class="dd">${escapeHtml(text6)}</span><span class="dd">${escapeHtml(text7)}</span><span class="dd">${escapeHtml(text8)}</span><span class="dd">${escapeHtml(text9)}</span><span class="dd">${escapeHtml(text10)}</span><span class="dd">${escapeHtml(text11)}</span><span class="dd">${escapeHtml(text12)}</span><span class="dd">${escapeHtml(text13)}</span><span class="dd">${escapeHtml(text14)}</span><span class="dd on">${escapeHtml(text15)}</span><span class="dd ev1">${escapeHtml(text16)}</span><span class="dd">${escapeHtml(text17)}</span><span class="dd">${escapeHtml(text18)}</span><span class="dd ev1">${escapeHtml(text19)}</span><span class="dd">${escapeHtml(text20)}</span><span class="dd">${escapeHtml(text21)}</span><span class="dd">${escapeHtml(text22)}</span><span class="dd">${escapeHtml(text23)}</span><span class="dd">${escapeHtml(text24)}</span><span class="dd">${escapeHtml(text25)}</span><span class="dd">${escapeHtml(text26)}</span><span class="dd">${escapeHtml(text27)}</span><span class="dd">${escapeHtml(text28)}</span><span class="dd">${escapeHtml(text29)}</span><span class="dd">${escapeHtml(text30)}</span><span class="dd">${escapeHtml(text31)}</span><span class="dd ev1">${escapeHtml(text32)}</span></div>
<div style="margin-top: 8px; border-top: 1px solid var(--line); padding-top: 6px;">
<button class="ln"><span class="c-cal"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 5h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM4 10h16M8 3v4M16 3v4"></path></svg></span><span><b>${escapeHtml(label)}</b><span class="sm mute">${escapeHtml(detail8)}</span></span></button>
<button class="ln"><span class="c-cal"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 5h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM4 10h16M8 3v4M16 3v4"></path></svg></span><span><b>${escapeHtml(label2)}</b><span class="sm mute">${escapeHtml(detail9)}</span></span></button></div></div></section>`;
}

export function renderRemindersWidget({ text, detail, text2, detail2 }) {
  return `<section class="wd w" draggable="true">
<div class="wh"><span>Reminders</span>
<button class="ib" aria-label="Fold Reminders"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 10l5 5 5-5"></path></svg></button></div>
<div class="wb">
<button class="ck"><span class="bx1 "></span><span class="">${escapeHtml(text)}<span class="sm mute" style="display: block;">${escapeHtml(detail)}</span></span></button>
<button class="ck"><span class="bx1 "></span><span class="">${escapeHtml(text2)}<span class="sm mute" style="display: block;">${escapeHtml(detail2)}</span></span></button></div></section>`;
}

export function renderWeatherWidget({ title, temperature, conditions }) {
  return `<section class="wd s" draggable="true">
<div class="wh"><span>${escapeHtml(title)}</span>
<button class="ib" aria-label="Fold Weather"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 10l5 5 5-5"></path></svg></button></div>
<div class="wb">
<div class="big1">${escapeHtml(temperature)}</div>
<div class="sm mute">${escapeHtml(conditions)}</div></div></section>`;
}

export function renderWorldClocksWidget({ text, text2, label, text3, label2 }) {
  return `<section class="wd s" draggable="true">
<div class="wh"><span>${escapeHtml(text)}</span>
<button class="ib" aria-label="Fold World clocks"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 10l5 5 5-5"></path></svg></button></div>
<div class="wb">
<div class="row" style="justify-content: space-between;"><span>${escapeHtml(text2)}</span><b style="font-weight: 600;">${escapeHtml(label)}</b></div>
<div class="row" style="justify-content: space-between;"><span>${escapeHtml(text3)}</span><b style="font-weight: 600;">${escapeHtml(label2)}</b></div></div></section>`;
}

export function renderDeliveriesWidget({ title, parcel, arrival }) {
  return `<section class="wd w" draggable="true">
<div class="wh"><span>${escapeHtml(title)}</span>
<button class="ib" aria-label="Fold Deliveries"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 10l5 5 5-5"></path></svg></button></div>
<div class="wb"><b style="font-weight: 600;">${escapeHtml(parcel)}</b>
<div class="sm mute">${escapeHtml(arrival)}</div>
<div class="mt" style="margin-top: 9px;"><i style="width: 75%;"></i></div></div></section>`;
}

export function renderQuickNoteWidget({ title, placeholder, draft, action }) {
  return `<section class="wd w" draggable="true">
<div class="wh"><span>${escapeHtml(title)}</span>
<button class="ib" aria-label="Fold Quick note"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 10l5 5 5-5"></path></svg></button></div>
<div class="wb"><textarea rows="2" aria-label="Quick note" placeholder="${escapeHtml(placeholder)}" style="border: 0px; padding: 0px; background: transparent; min-height: 46px;">${escapeHtml(draft)}</textarea>
<div class="row">
<button class="b">${escapeHtml(action)}</button></div></div></section>`;
}

export function renderGlancePanel({
  selected,
  selected2,
  selected3,
  calendarWidget,
  remindersWidget,
  weatherWidget,
  worldClocksWidget,
  deliveriesWidget,
  quickNoteWidget,
  detail,
  buttonLabel,
}) {
  return `<aside class="ask" aria-label="Side panel" style="--pw: 404px;">
<div class="rz" tabindex="0" role="separator" aria-label="Resize the panel" aria-orientation="vertical"></div>
<div class="ah">
<div class="seg" role="group" aria-label="Panel">
<button class="${selected ? "on" : ""}" title="Option 1">Glance</button>
<button class="${selected2 ? "on" : ""}" title="Option 2">Context</button>
<button class="${selected3 ? "on" : ""}" title="Option 3">Ask</button></div>
<button class="ib" aria-label="Close the panel"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M6 6l12 12M18 6L6 18"></path></svg></button></div>
<div class="ab" style="padding: 6px 14px 18px;">
<div class="gd">
${renderCalendarWidget(calendarWidget)}
${renderRemindersWidget(remindersWidget)}
${renderWeatherWidget(weatherWidget)}
${renderWorldClocksWidget(worldClocksWidget)}
${renderDeliveriesWidget(deliveriesWidget)}
${renderQuickNoteWidget(quickNoteWidget)}</div>
</div>
<div class="cp" style="flex-direction: row; align-items: center;"><span class="sm mute">${escapeHtml(detail)}</span>
<button class="b push">${escapeHtml(buttonLabel)}</button></div></aside>`;
}

export function renderCompletedActivityJob({ title, detail, age }) {
  return `<li class="jb s-done"><span class="jn"><b>${escapeHtml(title)}</b><span>${escapeHtml(detail)}</span></span><span class="jw"><span class="tk4"><svg class="ic" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" stroke-width="1.7"><path d="M5 12.500l4.500 4.500L19 7.500"></path></svg></span><span class="jws">${escapeHtml(age)}</span></span></li>`;
}

export function renderPausedActivityJob({ title, detail, action, age }) {
  return `<li class="jb s-paused"><span class="jn"><b>${escapeHtml(title)}</b><span>${escapeHtml(detail)}</span></span>
<button class="b">${escapeHtml(action)}</button><span class="jw"><span class="mk4" aria-hidden="true"></span><span class="jws">${escapeHtml(age)}</span></span></li>`;
}

/** A job's detail, one part per line: the state, then the count. The separator stays in the text for readers and tests. */
const activityDetail = (detail) => String(detail ?? '').split(' · ')
  .map(part => `<span class="jdp">${escapeHtml(part)}</span>`).join('<span class="jds"> · </span>');

export function renderActivityPanel({ heading, paragraph, jobs, text, text2, text3, text4, text5, buttonLabel, buttonLabel2, buttonLabel3, details = [], usage = false, interactive = false }) {
  if (interactive) {
    return `<div class="acp"><div class="ach"><h2>${escapeHtml(heading)}</h2></div>
<ul>${jobs.map(({ title, detail, state, stateText, notes, failures, action }, index) => `<li class="jb s-${state}" data-job="${escapeHtml(title)}" data-key="${escapeHtml(title)}">
<div class="jn"><b>${escapeHtml(title)}</b><span class="jd">${activityDetail(detail)}</span>
${notes?.length ? notes.map(note => `<span class="jt">${escapeHtml(note)}</span>`).join('') : ''}
${failures?.length ? `<details><summary>Failure details</summary><ul>${failures.map(reason => `<li>${escapeHtml(reason)}</li>`).join('')}</ul></details>` : ''}
${action ? `<button class="b" data-index="${index}">${escapeHtml(action)}</button>` : ''}</div>
<span class="jw">${state === 'done' ? `<span class="tk4">${iconSvg('check', 14)}</span>`
  : ['paused', 'failed', 'delayed'].includes(state) ? '<span class="mk4" aria-hidden="true"></span>'
  : state === 'working' ? '<span class="rg4" aria-hidden="true"></span>' : ''}<span class="jws">${escapeHtml(stateText || state[0].toUpperCase() + state.slice(1))}</span></span></li>`).join('')}</ul>
${details.length || usage ? `<details class="dtl"><summary>Details</summary>
${details.length ? `<dl class="dl4">${details.map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`).join('')}</dl>` : ''}
${usage ? `<button class="b" data-index="${jobs.length + 1}">See usage and limits</button>` : ''}</details>` : ''}
<div class="acf"><button class="b push" data-index="${jobs.length}">Close</button></div></div>`;
  }
  return `<div class="acp" role="dialog" tabindex="-1" aria-label="Activity">
<div class="ach">
<h2>${escapeHtml(heading)}</h2><p>${escapeHtml(paragraph)}</p></div>
<ul>
${renderList(jobs, {
  completedActivityJob: renderCompletedActivityJob,
  pausedActivityJob: renderPausedActivityJob,
})}</ul>
<div class="dtl">
<dl class="dl4"><dt>${escapeHtml(text)}</dt><dd>${escapeHtml(text2)}</dd><dt>${escapeHtml(text3)}</dt><dd>${escapeHtml(text4)}</dd><dt>Today</dt><dd>${escapeHtml(text5)}</dd></dl>
<button class="b" style="align-self: flex-start; margin: 0px 10px;">${escapeHtml(buttonLabel)}</button></div>
<div class="acf">
<button class="b t">${escapeHtml(buttonLabel2)}</button>
<button class="b push">${escapeHtml(buttonLabel3)}</button></div></div>`;
}

export function renderOpenGlance({ tabs, widgets, editing, canEdit, canAdd, canReset, strip = '' }) {
  return `<aside class="ask panel" aria-label="Side panel">
<div class="ah">
<div class="seg" role="tablist" aria-label="Side panel">
${tabs.map(({ id, label, badge }) => `<button class="${id === 'glance' ? 'on' : ''}" role="tab" data-action="open-panel" data-tab="${id}" id="panel-tab-${id}" aria-controls="panel-body" aria-selected="${id === 'glance'}" tabindex="${id === 'glance' ? 0 : -1}">${escapeHtml(label)}${badge || ''}</button>`).join('')}</div>
<button class="ib" aria-label="Close the side panel" data-action="toggle-panel"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M6 6l12 12M18 6L6 18"></path></svg></button></div>
${strip}<div class="ab panel-body" style="padding: 6px 14px 18px;" id="panel-body" role="tabpanel" tabindex="0" aria-labelledby="panel-tab-glance">
<div class="gd">${widgets}</div></div>
${canEdit ? `<div class="cp" style="flex-direction: row; align-items: center;">
${editing ? '' : '<span class="sm mute">Widgets that aren’t useful now stay out of the way</span>'}
${editing && canAdd ? '<button class="b add-widget" data-action="open-menu" data-menu="add-widget" aria-haspopup="menu">Add widgets</button>' : ''}
${editing && canReset ? '<button class="b" data-action="reset-glance">Reset Glance</button>' : ''}
<button class="b push" data-action="edit-glance" aria-pressed="${editing}">${editing ? 'Done' : 'Edit'}</button></div>` : ''}</aside>`;
}
