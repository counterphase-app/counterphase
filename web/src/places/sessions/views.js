/**
 * Rendering for local agent sessions (T3 Code, Claude Code, Codex) in Settings, Brief and Projects.
 * Every string read from transcripts or rollouts is hostile content and escaped via escapeHtml.
 * Every container carries `data-closed` and a CLOSED class so no other agent can read it via the page tool.
 */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { ago } from '../progress/model.js';

const FOLD_CHARS = 280;
const FOLD_LINES = 4;

/** Client-side defence-in-depth check matching LinkPolicy.allowsT3Thread (`t3code://threads/<env>/<id>`). */
export function isSafeT3Link(link) {
  if (typeof link !== 'string') return false;
  const trimmed = link.trim();
  if (!trimmed || trimmed.length > 2000) return false;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 't3code:' || parsed.hostname.toLowerCase() !== 'threads') return false;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  const segs = parsed.pathname.replace(/^\//, '').split('/');
  if (segs.length !== 2) return false;
  return segs.every((seg) => {
    if (!seg) return false;
    try {
      const dec = decodeURIComponent(seg);
      return Boolean(dec) && dec !== '.' && dec !== '..' && !dec.includes('?') && !dec.includes('#');
    } catch {
      return false;
    }
  });
}

function renderQuestionText(text) {
  if (!text) return '';
  const str = String(text);
  const lines = str.split('\n');
  if (str.length <= FOLD_CHARS && lines.length <= FOLD_LINES) {
    return `<span class="msg-body">${escapeHtml(str)}</span>`;
  }
  const preview = lines.slice(0, 2).join(' ').slice(0, 140).trim();
  return `<details class="msg-body-fold"><summary><span class="msg-body-preview">${escapeHtml(preview)}…</span> <span class="msg-body-more">Show more</span></summary><span class="msg-body">${escapeHtml(str)}</span></details>`;
}

/** Open control: `t3code://threads/<env>/<id>` when known, otherwise "Open folder" when available. */
export function renderSessionOpenControl(session, { readOnly = false, quiet = false, primary = false, plain = false } = {}) {
  const cls = plain
    ? 'session-open-link'
    : `btn session-open-btn${primary ? ' is-first' : quiet ? ' is-quiet' : ''}`;
  if (isSafeT3Link(session.link)) {
    const safe = escapeHtml(session.link);
    return `<a href="${safe}" class="${cls}" rel="noopener noreferrer" title="${safe}">${iconSvg('external', 14)}<span>Open in T3 Code</span></a>`;
  }
  if (session.canOpenFolder && !readOnly) {
    const label = session.folderName ? `Open folder (${session.folderName})` : 'Open folder';
    return `<button type="button" class="${cls}" data-action="session-open-folder" data-id="${escapeHtml(session.sessionId || session.id)}" title="${escapeHtml(label)}">${iconSvg('folder', 14)}<span>Open folder</span></button>`;
  }
  return '';
}

/** Render a local agent session question inside Brief → "Needs you". */
export function renderSessionNeed(state, line) {
  const now = Date.now();
  const busy = state.sessions?.busyId === line.sessionId;
  const openBtn = renderSessionOpenControl(
    { id: line.sessionId, link: line.link, canOpenFolder: line.canOpenFolder, folderName: line.folderName },
    { readOnly: Boolean(state.isReadOnly), primary: true },
  );
  const meta = [
    line.reminderDue ? '<span class="msg-urgent">Still waiting</span>' : '',
    line.project && line.project !== line.title ? `<span class="msg-proj">${escapeHtml(line.project)}</span>` : '',
    line.from ? escapeHtml(line.from) : '',
    line.at ? escapeHtml(ago(line.at, now)) : '',
  ].filter(Boolean).join(' · ');

  const dismissBtn = !state.isReadOnly
    ? `<button type="button" class="missed-dismiss session-dismiss-btn" data-action="session-dismiss" data-id="${escapeHtml(line.sessionId)}" data-question-key="${escapeHtml(line.questionKey || '')}" ${busy ? 'disabled' : ''}>Dismiss</button>`
    : '';

  return `
    <article class="need msg-need is-question session-need" data-closed data-key="${escapeHtml(line.id)}" data-session-id="${escapeHtml(line.sessionId)}">
      <div class="open">
        <span class="avatar medium tone-voice" aria-hidden="true">${iconSvg('ask', 17)}</span>
        <span class="day-text">
          <span class="item-title">${escapeHtml(line.title)}</span>
          ${renderQuestionText(line.detail)}
          ${meta ? `<span class="day-sub">${meta}</span>` : ''}
        </span>
      </div>
      ${openBtn || dismissBtn ? `<div class="msg-controls"><div class="need-acts msg-acts">${openBtn}${dismissBtn}</div></div>` : ''}
    </article>`;
}

/** Avoid repeating the verbatim question inside the last-line summary when the question is already shown. */
function distinctLastLine(lastLine, question, needsYou) {
  const line = String(lastLine || '').trim();
  if (!line) return '';
  if (!needsYou || !question) return line;
  const qFlat = String(question).replace(/\s+/g, ' ').trim();
  if (!qFlat || line === qFlat) return '';
  if (line.endsWith(qFlat)) return line.slice(0, line.length - qFlat.length).trim();
  return line;
}

/** Whether a session's waiting question is already surfaced in the Brief's "Needs you" section. */
function isSessionInNeeds(state, sessionId) {
  const lines = state?.page?.groups?.needs || state?.server?.needs || [];
  return lines.some((line) => line?.isSession && line.sessionId === sessionId);
}

/** Render an active agent session row inside Brief → Projects. */
export function renderSessionProjectRow(state, session, now = Date.now()) {
  const openBtn = renderSessionOpenControl(session, { readOnly: Boolean(state.isReadOnly), plain: true });
  const statusLabel = session.needsYou
    ? 'Needs you'
    : session.state === 'working'
      ? 'Working'
      : 'Active';
  const lastText = distinctLastLine(session.now, session.question, session.needsYou);
  const inNeeds = session.needsYou && isSessionInNeeds(state, session.sessionId || session.id);
  const waitingHtml = !session.needsYou
    ? ''
    : inNeeds
      ? '<span class="session-waiting-note">Waiting for your answer · in Needs you</span>'
      : session.question
        ? `<span class="session-waiting-note">${escapeHtml(session.question)}</span>`
        : '';
  const meta = [
    escapeHtml(session.from || session.agent),
    session.model ? escapeHtml(session.model) : '',
    !session.needsYou ? escapeHtml(statusLabel) : '',
    session.heardAt ? escapeHtml(ago(session.heardAt, now)) : '',
  ].filter(Boolean).join(' · ');

  return `
    <li class="work-row is-project is-session agent-session-row" data-closed data-key="session-${escapeHtml(session.id)}">
      <div class="work-project-col">
        <div class="work-text session-work-text">
          <b class="session-row-title">${escapeHtml(session.title)}</b>
          ${waitingHtml}
          ${lastText
            ? `<span class="work-line"><em>Last</em>${escapeHtml(lastText)}</span>`
            : ''}
          ${meta ? `<span class="day-sub">${meta}</span>` : ''}
          ${openBtn ? `<span class="session-row-acts">${openBtn}</span>` : ''}
        </div>
      </div>
    </li>`;
}

/** Render local agent sessions on the Projects page (alongside folder projects). */
export function renderSessionsOnProjectsPage(state, now = Date.now()) {
  const data = state.server?.sessions;
  const sessions = data?.sessions || [];
  if (!sessions.length) return '';

  const waiting = sessions.filter((s) => s.needsYou);
  const rows = sessions.map((s) => {
    const openBtn = renderSessionOpenControl(s, { readOnly: Boolean(state.isReadOnly) });
    const badge = s.needsYou
      ? `<span class="session-pill">${s.reminderDue ? 'Still waiting' : 'Needs you'}</span>`
      : s.state === 'working'
        ? '<span class="pr-badge pr-st-now">Working</span>'
        : '<span class="pr-badge pr-st-todo">Active</span>';
    const lastText = distinctLastLine(s.lastLine, s.question, s.needsYou);
    const meta = [
      escapeHtml(s.agent),
      s.model ? escapeHtml(s.model) : '',
      s.lastActiveAt ? `Last active ${escapeHtml(ago(s.lastActiveAt, now))}` : '',
    ].filter(Boolean).join(' · ');

    return `
      <article class="pr-card agent-session-card agent-session-row" data-closed data-session-id="${escapeHtml(s.id)}">
        <div class="session-card-head">
          <div class="session-card-titles">
            <h3>${escapeHtml(s.place)}</h3>
            ${s.title && s.title !== s.place ? `<p class="pr-project-sub">${escapeHtml(s.title)}</p>` : ''}
          </div>
          <div class="session-card-right">
            ${badge}
            ${openBtn}
          </div>
        </div>
        ${s.needsYou && s.question
          ? `<p class="session-card-question">${iconSvg('ask', 14)}<span>${escapeHtml(s.question)}</span></p>`
          : ''}
        ${lastText
          ? `<p class="session-card-last">${escapeHtml(lastText)}</p>`
          : ''}
        <p class="pr-meta"><span>${meta}</span></p>
      </article>`;
  }).join('');

  return `
    <section class="pr-section agent-sessions" data-closed aria-label="Agent sessions">
      <div class="pr-sec-head">
        <div class="pr-sec-title">
          <h2>Agent sessions</h2>
          <span class="pr-count">${sessions.length}</span>
          ${waiting.length ? `<span class="session-pill">${waiting.length} ${waiting.length === 1 ? 'needs' : 'need'} you</span>` : ''}
        </div>
      </div>
      <div class="pr-rows">${rows}</div>
    </section>`;
}

const REMINDER_LABELS = Object.freeze({
  0: 'Off',
  5: 'After 5 minutes',
  15: 'After 15 minutes (default)',
  30: 'After 30 minutes',
  60: 'After 1 hour',
});

/** Settings control for local agent sessions: one switch per source + unanswered reminder delay. */
export function renderSessionSettings(state) {
  const data = state.server?.sessions || { sources: { claude: false, codex: false }, reminderMinutes: 15, reminderOptions: [0, 5, 15, 30, 60] };
  const sources = data.sources || { claude: false, codex: false };
  const reminderMinutes = Number.isInteger(data.reminderMinutes) ? data.reminderMinutes : 15;
  const options = Array.isArray(data.reminderOptions) && data.reminderOptions.length ? data.reminderOptions : [0, 5, 15, 30, 60];
  const busy = Boolean(state.sessions?.busy || state.sectionRefresh?.agents?.busy);

  return `
    <div class="agent-sessions-settings" data-closed>
      <ul class="choice-list session-source-list">
        ${indexChoices(data, busy)}
        <li data-key="session-source-claude" class="${sources.claude ? '' : 'is-off'}">
          <div class="agent-about">
            <b>Claude Code sessions</b>
            <span class="setting-note">Show recent projects, session titles, questions and the last reply from local Claude Code logs.</span>
          </div>
          <button type="button" role="switch" class="switch" id="session-source-claude" data-action="session-source-toggle" data-id="claude" aria-checked="${Boolean(sources.claude)}" aria-label="Claude Code sessions" ${busy ? 'disabled' : ''}><i></i></button>
        </li>
        <li data-key="session-source-codex" class="${sources.codex ? '' : 'is-off'}">
          <div class="agent-about">
            <b>Codex sessions</b>
            <span class="setting-note">Show recent session titles, questions and the last reply from local Codex logs.</span>
          </div>
          <button type="button" role="switch" class="switch" id="session-source-codex" data-action="session-source-toggle" data-id="codex" aria-checked="${Boolean(sources.codex)}" aria-label="Codex sessions" ${busy ? 'disabled' : ''}><i></i></button>
        </li>
      </ul>
      <div class="check-row session-reminder-row">
        <label for="session-reminder-minutes">Remind me about unanswered questions</label>
        <select id="session-reminder-minutes" class="field" data-action="session-reminder-minutes" ${busy ? 'disabled' : ''}>
          ${options.map((min) => `<option value="${min}" ${reminderMinutes === min ? 'selected' : ''}>${escapeHtml(REMINDER_LABELS[min] || `After ${min} minutes`)}</option>`).join('')}
        </select>
      </div>
      <p class="setting-note">Project titles and session details stay on this computer. Turning off a source removes it from this view.</p>
      <details class="session-how-details">
        <summary>How this works</summary>
        <p class="setting-note">Counterphase checks recent agent sessions on this computer for questions and updates. Your connected agents can also report progress directly.</p>
      </details>
    </div>`;
}

const indexSources = [
  ['t3', 'T3 Code', 'Show project and thread titles from the local T3 Code database.'],
  ['claudeIndex', 'Claude Code', 'Read local session logs to show folder and thread titles.'],
  ['codexIndex', 'Codex', 'Show folder names and thread titles from the local Codex database.'],
];

function indexChoices(data, busy) {
  return indexSources.map(([id, name, note]) => `<li data-key="session-source-${id}">
    <div class="agent-about"><b>${name} projects</b><span class="setting-note">${note}</span></div>
    <button type="button" class="switch" role="switch" data-action="session-source-toggle" data-id="${id}"
      aria-checked="${Boolean(data.indexes?.[id])}" aria-label="${name} projects" ${busy ? 'disabled' : ''}><i></i></button>
    </li>`).join('');
}
