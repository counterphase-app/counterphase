import { escapeHtml } from '../shared/html.js';
import { renderSidebar, renderPanelRail, renderMobileNavigation } from './frame.js';
import { renderBriefDay, renderBriefEdition, renderPausedBriefDay } from './brief.js';
import {
  renderMailMessagePage,
  renderMailParcelPage,
  renderMailQuietPage,
  renderMailReplyPage,
} from './mail.js';
import { renderProfileMenu, renderGlancePanel, renderActivityPanel } from './panels.js';
import { renderDesignHeader } from './header.js';
import { renderDesignAgenda } from './agenda.js';

export function renderBriefFailedScreen({ pageTitle, header, sidebar, briefDay, panelRail, mobileNavigation }) {
  return `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(pageTitle)}</title>
<link rel="stylesheet" href="../styles.css"></head>
<body>
<div class="app paper a-idle" tabindex="-1" style="outline: none;">
${renderDesignHeader(header)}
<div class="vh4" role="status" aria-live="polite"></div>
<div class="body">
${renderSidebar(sidebar)}
${renderBriefDay(briefDay)}
${renderPanelRail(panelRail)}
${renderMobileNavigation(mobileNavigation)}</div></div>
</body></html>`;
}

export function renderBriefEditionScreen({ pageTitle, header, sidebar, briefEdition, panelRail, mobileNavigation }) {
  return `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(pageTitle)}</title>
<link rel="stylesheet" href="../styles.css"></head>
<body>
<div class="app paper a-idle" tabindex="-1" style="outline: none;">
${renderDesignHeader(header)}
<div class="vh4" role="status" aria-live="polite"></div>
<div class="body">
${renderSidebar(sidebar)}
${renderBriefEdition(briefEdition)}
${renderPanelRail(panelRail)}
${renderMobileNavigation(mobileNavigation)}</div></div>
</body></html>`;
}

export function renderMailMessageScreen({ pageTitle, header, sidebar, mailMessagePage, panelRail, mobileNavigation }) {
  return `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(pageTitle)}</title>
<link rel="stylesheet" href="../styles.css"></head>
<body>
<div class="app paper a-idle" tabindex="-1" style="outline: none;">
${renderDesignHeader(header)}
<div class="vh4" role="status" aria-live="polite"></div>
<div class="body">
${renderSidebar(sidebar)}
${renderMailMessagePage(mailMessagePage)}
${renderPanelRail(panelRail)}
${renderMobileNavigation(mobileNavigation)}</div></div>
</body></html>`;
}

export function renderMailParcelScreen({ pageTitle, header, sidebar, mailParcelPage, panelRail, mobileNavigation }) {
  return `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(pageTitle)}</title>
<link rel="stylesheet" href="../styles.css"></head>
<body>
<div class="app paper a-idle" tabindex="-1" style="outline: none;">
${renderDesignHeader(header)}
<div class="vh4" role="status" aria-live="polite"></div>
<div class="body">
${renderSidebar(sidebar)}
${renderMailParcelPage(mailParcelPage)}
${renderPanelRail(panelRail)}
${renderMobileNavigation(mobileNavigation)}</div></div>
</body></html>`;
}

export function renderMailQuietScreen({ pageTitle, header, sidebar, mailQuietPage, panelRail, mobileNavigation }) {
  return `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(pageTitle)}</title>
<link rel="stylesheet" href="../styles.css"></head>
<body>
<div class="app paper a-idle" tabindex="-1" style="outline: none;">
${renderDesignHeader(header)}
<div class="vh4" role="status" aria-live="polite"></div>
<div class="body">
${renderSidebar(sidebar)}
${renderMailQuietPage(mailQuietPage)}
${renderPanelRail(panelRail)}
${renderMobileNavigation(mobileNavigation)}</div></div>
</body></html>`;
}

export function renderMailReplyScreen({ pageTitle, header, sidebar, mailReplyPage, panelRail, mobileNavigation }) {
  return `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(pageTitle)}</title>
<link rel="stylesheet" href="../styles.css"></head>
<body>
<div class="app paper a-idle" tabindex="-1" style="outline: none;">
${renderDesignHeader(header)}
<div class="vh4" role="status" aria-live="polite"></div>
<div class="body">
${renderSidebar(sidebar)}
${renderMailReplyPage(mailReplyPage)}
${renderPanelRail(panelRail)}
${renderMobileNavigation(mobileNavigation)}</div></div>
</body></html>`;
}

export function renderAgendaScreen({ header, sidebar, agenda, panelRail, mobileNavigation }) {
  return `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Agenda</title>
<link rel="stylesheet" href="../styles.css"></head>
<body>
<div class="app paper a-idle" tabindex="-1" style="outline: none;">
${renderDesignHeader(header)}
<div class="vh4" role="status" aria-live="polite"></div>
<div class="body">
${renderSidebar(sidebar)}
${renderDesignAgenda(agenda)}
${renderPanelRail(panelRail)}
${renderMobileNavigation(mobileNavigation)}</div></div>
</body></html>`;
}

export function renderMenuScreen({ pageTitle, header, profileMenu, sidebar, briefEdition, panelRail, mobileNavigation }) {
  return `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(pageTitle)}</title>
<link rel="stylesheet" href="../styles.css"></head>
<body>
<div class="app paper a-idle" tabindex="-1" style="outline: none;">
${renderDesignHeader(header)}
<div class="vh4" role="status" aria-live="polite"></div>
${renderProfileMenu(profileMenu)}
<div class="body">
${renderSidebar(sidebar)}
${renderBriefEdition(briefEdition)}
${renderPanelRail(panelRail)}
${renderMobileNavigation(mobileNavigation)}</div></div>
</body></html>`;
}

export function renderGlanceScreen({ header, sidebar, briefEdition, glancePanel, mobileNavigation }) {
  return `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Glance</title>
<link rel="stylesheet" href="../styles.css"></head>
<body>
<div class="app paper a-idle asking gp" tabindex="-1" style="outline: none;">
${renderDesignHeader(header)}
<div class="vh4" role="status" aria-live="polite"></div>
<div class="body">
${renderSidebar(sidebar)}
${renderBriefEdition(briefEdition)}
<div class="scrim"></div>
${renderGlancePanel(glancePanel)}
${renderMobileNavigation(mobileNavigation)}</div></div>
</body></html>`;
}

export function renderActivityScreen({ pageTitle, header, activityPanel, sidebar, pausedBriefDay, panelRail, mobileNavigation }) {
  return `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(pageTitle)}</title>
<link rel="stylesheet" href="../styles.css"></head>
<body>
<div class="app paper a-idle" tabindex="-1" style="outline: none;">
${renderDesignHeader(header)}
<div class="vh4" role="status" aria-live="polite"></div>
<button class="pbk" aria-label="Close activity" tabindex="-1"></button>
${renderActivityPanel(activityPanel)}
<div class="body">
${renderSidebar(sidebar)}
${renderPausedBriefDay(pausedBriefDay)}
${renderPanelRail(panelRail)}
${renderMobileNavigation(mobileNavigation)}</div></div>
</body></html>`;
}
