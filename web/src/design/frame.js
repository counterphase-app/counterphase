import { iconSvg } from '../shared/icons.js';
import { escapeHtml } from '../shared/html.js';

export function renderSidebar({
  library = false,
  selected,
  selected2,
  selected3,
  selected4,
  detail,
  selected5,
  selected6,
  selected7,
  selected8,
  selected9,
  selected10,
  initials,
  label,
  available,
  collapsed = false,
  activityLabel,
  panelOpen,
}) {
  return `<nav class="sb" aria-label="Places">
<div class="top">
<button class="brand w-idle" aria-label="${escapeHtml(activityLabel || 'Activity: nothing needs you')}"${activityLabel ? ' data-action="open-menu" data-menu="design-activity" aria-haspopup="dialog" aria-expanded="false"' : ''}><span class="wv4"><svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2.0 9.5 v5"></path><path d="M5.3 6.5 v11"></path><path d="M8.6 3.5 v17"></path><path d="M11.9 6.0 v12"></path><path d="M15.2 3.0 v18"></path><path d="M18.5 7.5 v9"></path><path d="M21.8 9.5 v5"></path></svg></span></button><span class="lb">Counterphase</span>
<button class="ib" data-action="toggle-sidebar" aria-label="${collapsed ? 'Expand navigation' : 'Close the sidebar'}" aria-expanded="${!collapsed}" style="width: 34px; height: 34px; margin-left: auto;"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 5h16v14H4zM9 5v14"></path></svg></button></div>
<button class="${selected ? "opt on" : "opt "}" data-action="open-find" aria-label="Find or ask"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M11 4.500a6.500 6.500 0 1 1 0 13 6.500 6.500 0 0 1 0-13zM16 16l4.500 4.500"></path></svg><span class="lb">Find or ask</span></button>
${available ? '' : '<h3></h3>'}
${!available || available.includes('today') ? `<button class="${selected2 ? "opt on" : "opt "}" data-action="nav" data-section="today"${available && selected2 ? ' aria-current="page"' : ''} aria-label="Brief"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2.0 9.5 v5"></path><path d="M5.3 6.5 v11"></path><path d="M8.6 3.5 v17"></path><path d="M11.9 6.0 v12"></path><path d="M15.2 3.0 v18"></path><path d="M18.5 7.5 v9"></path><path d="M21.8 9.5 v5"></path></svg><span class="lb">Brief</span></button>` : ''}
${!available || available.includes('feed') ? `<button class="${selected3 ? "opt on" : "opt "}" data-action="nav" data-section="feed"${available && selected3 ? ' aria-current="page"' : ''} aria-label="Feed"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 3h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zM8 20h8"></path></svg><span class="lb">Feed</span></button>` : ''}
${!available || available.includes('mail') ? `<button class="${selected4 ? "opt on" : "opt "}" data-action="nav" data-section="mail"${available && selected4 ? ' aria-current="page"' : ''} aria-label="Mail"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 8l8 6 8-6"></path></svg><span class="lb">Mail</span>${detail || !available ? `<span class="lb push sm mute">${escapeHtml(detail)}</span>` : ''}</button>` : ''}
${!available || available.includes('event') ? `<button class="${selected5 ? "opt on" : "opt "}" data-action="nav" data-section="event"${available && selected5 ? ' aria-current="page"' : ''} aria-label="Agenda"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 5h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM4 10h16M8 3v4M16 3v4"></path></svg><span class="lb">Agenda</span></button>` : ''}
${!available || available.includes('saved') ? `<button class="${library ? "opt on" : "opt "}" data-action="nav" data-section="saved"${available && library ? ' aria-current="page"' : ''} aria-label="Library"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 4h10v16l-5-4-5 4z"></path></svg><span class="lb">Library</span></button>` : ''}
<button class="${selected6 ? "opt on" : "opt "}" data-action="take-result" data-act="command" data-id="saved-feed" aria-label="Saved"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 4h10v16l-5-4-5 4z"></path></svg><span class="lb">Saved</span></button>
<button class="${selected7 ? "opt on" : "opt "}" data-action="nav" data-section="note" aria-label="Notes"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M5 4h14v11l-5 5H5zM14 20v-5h5M9 9h6M9 12.500h4"></path></svg><span class="lb">Notes</span></button>
<button class="${selected8 ? "opt on" : "opt "}" data-action="take-result" data-act="command" data-id="pinned" aria-label="Pinned"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M9 3h6l-1 6 3 4H7l3-4zM12 13v8"></path></svg><span class="lb">Pinned</span></button>
<button class="${selected9 ? "opt on" : "opt "}" data-action="take-result" data-act="command" data-id="archive" aria-label="Archive"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 4h16v5H4zM5 9v11h14V9M10 13h4"></path></svg><span class="lb">Archive</span></button><span style="flex: 1 1 0%;"></span>
${panelOpen === undefined ? '' : `<button class="opt panel-toggle${panelOpen ? ' on' : ''}" data-action="toggle-panel" aria-expanded="${panelOpen}" aria-label="${panelOpen ? 'Hide panel' : 'Show panel'}" title="${panelOpen ? 'Hide panel' : 'Show panel: Glance, Context and Ask'} (])">${iconSvg('panel', 18)}<span class="lb">${panelOpen ? 'Hide panel' : 'Show panel'}</span></button>`}
<button class="${selected10 ? "opt on" : "opt "}" data-action="open-menu" data-menu="phone-places" data-key="phone-places" aria-haspopup="menu" aria-label="Settings and more" title="Settings and more"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6z"></path></svg><span class="lb">Settings and more</span></button></nav>`;
}

export function renderPanelRail({ context = true, ask = true, production = false } = {}) {
  // In the app each button also says in words what it opens, and the strip can be put away (frame/shell.css).
  const word = (text) => production ? `<span class="rail-lb">${text}</span>` : '';
  return `<div class="rail${production ? ' panel-rail' : ''}" role="group" aria-label="Open the panel">
<button class="ib" data-action="open-panel" data-tab="glance" aria-label="Glance" title="Glance: calendar, tasks and widgets (Option 1)"><svg class="ic" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"></path></svg>${word('Glance')}</button>
<button class="ib" data-action="open-panel" data-tab="summary" ${context ? '' : 'disabled '}aria-label="Context" title="${context ? 'Context: a summary and related items for what is open (Option 2)' : 'Context: open an item first'}"><svg class="ic" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 6h16M4 10h10M4 14h16M4 18h8"></path></svg>${word('Context')}</button>
${ask ? `<button class="ib" data-action="open-panel" data-tab="ask" aria-label="Ask" title="Ask: questions about your mail, feeds and calendar (Option 3)"><svg class="ic" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 5h16v11H11l-5 4v-4H4z"></path></svg>${word('Ask')}</button>` : ''}${production ? `
<button class="ib rail-hide" data-action="hide-side-panel" aria-label="Hide side panel" title="Hide the side panel and this strip. Bring it back with Show panel at the top, or ]."><svg class="ic" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><rect x="3.5" y="5" width="17" height="14" rx="3"></rect><path d="M14.5 5v14M9 10l2 2-2 2"></path></svg>${word('Hide')}</button>` : ''}</div>`;
}

export function renderMobileNavigation({ selected, selected2, selected3, selected4, library = false, available, panelOpen, mailNew = 0 }) {
  return `<div class="tab">
<nav aria-label="Places">
${!available || available.includes('today') ? `<button class="${selected ? "on" : ""}" data-action="nav" data-section="today"${available && selected ? ' aria-current="page"' : ''}><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2.0 9.5 v5"></path><path d="M5.3 6.5 v11"></path><path d="M8.6 3.5 v17"></path><path d="M11.9 6.0 v12"></path><path d="M15.2 3.0 v18"></path><path d="M18.5 7.5 v9"></path><path d="M21.8 9.5 v5"></path></svg>Brief</button>` : ''}
${!available || available.includes('feed') ? `<button class="${selected2 ? "on" : ""}" data-action="nav" data-section="feed"${available && selected2 ? ' aria-current="page"' : ''}><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 3h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zM8 20h8"></path></svg>Feed</button>` : ''}
${!available || available.includes('mail') ? `<button class="${selected3 ? "on" : ""}" data-action="nav" data-section="mail"${available && selected3 ? ' aria-current="page"' : ''}><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 8l8 6 8-6"></path></svg>Mail${mailNew ? `<span class="mail-new-dot" title="Just in"><span class="sr-only">, </span>${mailNew}<span class="sr-only"> new</span></span>` : ''}</button>` : ''}
${!available || available.includes('event') ? `<button class="${selected4 ? "on" : ""}" data-action="nav" data-section="event"${available && selected4 ? ' aria-current="page"' : ''}><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 5h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM4 10h16M8 3v4M16 3v4"></path></svg>Agenda</button>` : ''}
${!available || available.includes('saved') ? `<button class="${library ? "on" : ""}" data-action="nav" data-section="saved"${available && library ? ' aria-current="page"' : ''}><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 4h10v16l-5-4-5 4z"></path></svg>Library</button>` : ''}</nav>
<button data-action="toggle-panel"${panelOpen === false ? ' aria-haspopup="menu"' : ''}${panelOpen === undefined ? '' : ` aria-expanded="${panelOpen}"`}><svg class="ic" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"></path></svg>Panel</button></div>`;
}
