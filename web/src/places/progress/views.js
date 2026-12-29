/**
 * Renders the Projects place (agent progress).
 * All text from STATUS.md is untrusted and escaped with escapeHtml.
 */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { renderDoneLooksLike } from '../../shared/doneLooksLikeView.js';
import { findMatchingQuestion, renderMessageLink } from '../messages/views.js';
import { renderMessageControls } from '../messages/message-item.js';
import { renderSessionSettings } from '../sessions/views.js';
import { renderAgents } from '../agents/views.js';
import { renderSectionRefreshButton, renderSectionRefreshStatus } from '../../frame/sectionRefresh.js';
import { projectThreads, renderThreads, threadWorking } from '../projects/threads.js';
import { PROGRESS_COPY } from './copy.js';
import {
  ago,
  dueText,
  FINISHED_STATES,
  finishedLately,
  isLate,
  needsInOrder,
  projectsInOrder,
  STATE_LABELS,
  stepsByStates,
  waitingInOrder,
  when,
} from './model.js';
import { isNotStartedProject } from './state.js';

const dueTag = (due, now) => {
  if (!due) return '';
  const late = isLate({ due }, now);
  return `<span class="pr-tag${late ? ' is-late' : ''}">${escapeHtml(dueText(due, now))}</span>`;
};

const stateBadge = (state) =>
  `<span class="pr-badge pr-st-${escapeHtml(state)}">${escapeHtml(STATE_LABELS[state] || state)}</span>`;

function stepCircle(state) {
  if (state === 'confirmed' || state === 'tested') {
    return `<span class="pr-circle pr-st-${state}" aria-hidden="true">${iconSvg('check', 12)}</span>`;
  }
  if (state === 'done') {
    return `<span class="pr-circle pr-st-done" aria-hidden="true">${iconSvg('check', 12)}</span>`;
  }
  if (state === 'now') return '<span class="pr-circle pr-st-now" aria-hidden="true"><span></span></span>';
  if (state === 'waiting') return '<span class="pr-circle pr-st-waiting" aria-hidden="true"><span></span></span>';
  return '<span class="pr-circle pr-st-todo" aria-hidden="true"></span>';
}

function renderShortList(listId, items, limit, expandedLists, wrap) {
  const isOpen = Boolean(expandedLists[listId]);
  if (items.length <= limit + 2 || isOpen) {
    const toggle = items.length > limit + 2
      ? `<button type="button" class="pr-more-btn" data-action="progress-more" data-id="${escapeHtml(listId)}">Show fewer</button>`
      : '';
    return `${wrap(items.join(''))}${toggle}`;
  }
  return `${wrap(items.slice(0, limit).join(''))}<button type="button" class="pr-more-btn" data-action="progress-more" data-id="${escapeHtml(listId)}">Show ${items.length - limit} more</button>`;
}

const progressItemsOf = (state) => Array.isArray(state.server?.messages?.progressItems) ? state.server.messages.progressItems : [];

const normTitle = (value) => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** A normal project+line question that belongs under this STATUS.md need, from the server's progress items. */
function progressQuestionFor(state, project, line) {
  const items = progressItemsOf(state);
  if (!Array.isArray(state.server?.messages?.progressItems)) return findMatchingQuestion(state, project, line);
  const pNorm = normTitle(project);
  const lNorm = normTitle(line);
  return items.find((item) => item.kind === 'question' && normTitle(item.project) === pNorm && (normTitle(item.statusLine) === lNorm || normTitle(item.title) === lNorm)) || null;
}

function questionControls(state, msg) {
  if (!msg) return '';
  const messageId = msg.messageId ?? msg.id;
  const item = {
    kind: 'question',
    title: msg.title,
    messageId,
    revision: msg.revision,
    allowFreeText: msg.allowFreeText,
    actions: msg.actions || (msg.answers || []).slice(0, 4).map((label) => ({ label, path: '/api/messages/answer', body: { id: messageId, answer: label, revision: msg.revision } })),
  };
  return renderMessageControls(state, item, { withRemove: false });
}

function renderNeedCard(need, now, state, matchedQuestionIds) {
  const msg = state ? progressQuestionFor(state, need.project, need.title) : null;
  const messageId = msg?.messageId ?? msg?.id;
  if (messageId) matchedQuestionIds.add(messageId);
  const controls = questionControls(state, msg);
  return `
  <li class="pr-need-card" ${msg ? `data-message-id="${escapeHtml(messageId)}"` : ''}>
    <div class="pr-need-body">
      <p class="pr-need-proj">${escapeHtml(need.project)}</p>
      <p class="pr-need-title">${escapeHtml(need.title)}</p>
      ${msg?.text ? `<p class="msg-body">${escapeHtml(msg.text)}</p>` : ''}
      ${msg?.link ? renderMessageLink(msg.link) : ''}
      ${need.blocks ? `<p class="pr-need-detail">Blocks: ${escapeHtml(need.blocks)}</p>` : ''}
      ${need.how ? `<p class="pr-need-how">${escapeHtml(need.how)}</p>` : ''}
      <p class="pr-meta">${dueTag(need.due, now)}${msg?.from ? `<span>${escapeHtml(msg.from)}</span>` : ''}${need.changed || need.on ? `<span>Asked ${escapeHtml(when(need, now))}</span>` : ''}</p>
      ${controls ? `<div class="msg-controls" style="padding-left:0;margin-top:8px">${controls}</div>` : ''}
    </div>
  </li>`;
}

/** Normal alerts, results and unmatched project questions from the agent, in place with Dismiss. */
function renderAgentProgressItems(state, now, matchedQuestionIds) {
  const items = progressItemsOf(state).filter((item) => item.kind !== 'question' || !matchedQuestionIds.has(item.messageId));
  if (!items.length) return '';
  const rows = items.map((item) => {
    const controls = renderMessageControls(state, item, { withRemove: false });
    const meta = [item.project ? escapeHtml(item.project) : '', item.from ? escapeHtml(item.from) : '', item.at ? escapeHtml(ago(item.at, now)) : ''].filter(Boolean).join(' · ');
    return `
      <li class="pr-agent-row${item.state === 'seen' ? ' is-seen' : ''}" data-key="${escapeHtml(item.id)}" data-message-id="${escapeHtml(item.messageId)}" data-state="${escapeHtml(item.state || '')}">
        <div class="pr-agent-body">
          <p class="pr-agent-title">${escapeHtml(item.title)}</p>
          ${item.detail || item.text ? `<p class="msg-body">${escapeHtml(item.detail || item.text)}</p>` : ''}
          ${renderMessageLink(item.link)}
          ${meta ? `<p class="pr-meta">${meta}</p>` : ''}
        </div>
        ${controls ? `<div class="msg-controls" style="padding-left:0;margin-top:8px">${controls}</div>` : ''}
      </li>`;
  }).join('');
  return `
    <section class="pr-section pr-agent-items" aria-label="From your agents">
      <div class="pr-sec-head"><h2>From your agents</h2><span class="pr-count">${items.length}</span></div>
      <ul class="pr-list pr-card">${rows}</ul>
    </section>`;
}

function renderStepRow(step, now) {
  const detail = step.state === 'waiting'
    ? `Waiting for: ${step.for || 'nobody wrote down why'}`
    : step.proof || (step.state === 'done' ? 'Not checked by anyone else yet' : '');
  const metaParts = [
    step.by ? escapeHtml(step.by) : '',
    dueTag(step.due, now),
    `<span>Changed ${escapeHtml(when(step, now))}</span>`,
  ].filter(Boolean);
  return `
    <li class="pr-step pr-st-${escapeHtml(step.state)}">
      ${stepCircle(step.state)}
      <div class="pr-step-text">
        <p class="pr-step-title">${escapeHtml(step.title)}</p>
        ${detail ? `<p class="pr-step-detail">${escapeHtml(detail)}</p>` : ''}
        <p class="pr-meta">${metaParts.join('')}</p>
      </div>
      ${stateBadge(step.state)}
    </li>`;
}

const folderName = (folder) => String(folder || '').replace(/[/\\]+$/, '').split(/[/\\]/).pop() || folder;

function renderRulesOfferLine(projectsWithoutRule) {
  if (!projectsWithoutRule.length) return '';
  const ids = projectsWithoutRule.map((p) => p.id);
  return `<p class="pr-rules-offer">${escapeHtml(PROGRESS_COPY.rulesOfferPrefix)}<button type="button" class="pr-rules-link" data-action="progress-rules-add" data-ids="${escapeHtml(ids.join(','))}">${escapeHtml(PROGRESS_COPY.rulesOfferLink)}</button></p>`;
}

function renderProjectCard(project, now, openIds, state, threads, { needs = [], matchedIds, slim = false } = {}) {
  const isOpen = openIds.includes(project.id);
  const ready = project.steps.filter((s) => FINISHED_STATES.includes(s.state)).length;
  const next = project.steps.find((s) => s.state === 'todo');
  const previewSteps = project.steps.length <= 5 ? project.steps : [
    ...project.steps.filter(s => s.state === 'waiting' || s.state === 'now'),
    ...project.steps.filter(s => s.state === 'todo' || FINISHED_STATES.includes(s.state)),
  ].slice(0, 5);
  const waiting = project.steps.filter((s) => s.state === 'waiting').length;
  const delivered = project.steps.filter(s => ['tested', 'confirmed'].includes(s.state)).at(-1);
  const latestUpdate = project.latestUpdate || '';
  const latestUpdateAt = project.latestUpdateAt || project.updated;
  const summary = [
    ['Goal', project.goal || project.doneLooksLike],
    ['Latest update', latestUpdate],
    ['Delivered', delivered && `${delivered.title} · ${STATE_LABELS[delivered.state]}`],
    ['Next step', next && !previewSteps.includes(next) ? next.title : ''],
  ].filter(([, value]) => value);
  const isOutOfDate = Boolean(project.statusOutOfDate || project.stale);
  const updatedHtml = project.updated
    ? (isOutOfDate
      ? `<span class="pr-updated pr-updated-stale">${iconSvg('clock', 12)}<span>Updated ${escapeHtml(ago(project.updated, now))} · ${escapeHtml(PROGRESS_COPY.staleMetaSuffix)}</span></span>`
      : `<span class="pr-updated">${escapeHtml(ago(project.updated, now))}</span>`)
    : '';
  const footParts = [
    project.owner ? escapeHtml(project.owner) : '',
    project.due ? escapeHtml(dueText(project.due, now)) : '',
    project.folder ? `<span title="${escapeHtml(`${project.folder}/STATUS.md`)}">${escapeHtml(`From STATUS.md in ${folderName(project.folder)}`)}</span>` : '',
  ].filter(Boolean);

  return `
    <article data-key="folder-${escapeHtml(project.id)}" class="pr-card pr-project${project.issue ? ' has-issue' : ''}">
      <div class="pr-project-row">
        <button type="button" class="pr-project-head" data-action="progress-toggle" data-id="${escapeHtml(project.id)}" aria-expanded="${isOpen}">
          <div class="pr-project-left">
            <div class="pr-project-titles">
              <h3>${escapeHtml(project.title)}</h3>
            </div>
          </div>
          <div class="pr-project-right">
            <div class="pr-project-stats">
              <span class="pr-steps-count">${slim ? (project.due ? escapeHtml(dueText(project.due, now)) : 'Planned') : project.steps.length ? `${ready} of ${project.steps.length} steps reported done` : 'No steps recorded'}</span>
              ${updatedHtml}
            </div>
            <span class="pr-chevron" aria-hidden="true">${iconSvg(isOpen ? 'down' : 'forward', 14)}</span>
          </div>
        </button>
        <button type="button" class="icon-btn pr-card-dots" data-action="progress-card-menu" data-id="${escapeHtml(project.id)}" aria-haspopup="menu" aria-label="${escapeHtml(`More for ${project.title}`)}" title="More">${iconSvg('dots', 17)}</button>
      </div>
      ${project.issue ? `<p class="pr-issue" role="status">${escapeHtml(project.issue.message)}</p>` : ''}
      ${!slim || isOpen ? `<div class="pr-card-preview">
        ${summary.length ? `<dl class="pr-overview">${summary.map(([label, value]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}</dl>` : ''}
        ${needs.length && project.steps.length && project.steps.length <= 18 ? `<div class="pr-track" aria-hidden="true">${project.steps.map(step => `<span class="pr-pill pr-st-${escapeHtml(step.state)}"></span>`).join('')}</div>` : ''}
        ${!isOpen && previewSteps.length ? `<ol class="pr-preview-steps">${previewSteps.map(step => `<li>
          ${stepCircle(step.state)}<span>${escapeHtml(step.title)}${step.by ? ` <small>· ${escapeHtml(step.by)}</small>` : ''}${step.for ? `<small class="pr-block-reason">${escapeHtml(step.for)}</small>` : ''}</span><small>${escapeHtml(STATE_LABELS[step.state] || step.state)}</small>
        </li>`).join('')}</ol>` : ''}
        ${!summary.length && !project.steps.length ? '<p class="pr-overview-note">No project plan recorded.</p>' : ''}
        ${needs.length ? `<ul class="pr-inline-needs">${needs.map(need => renderNeedCard(need, now, state, matchedIds)).join('')}</ul>` : ''}
      </div>` : ''}
      ${renderThreads(threads, state, now)}
      ${isOpen ? `
        <div class="pr-project-body">
          ${renderDoneLooksLike({
            id: project.id,
            prefix: 'progress',
            doneLooksLike: project.doneLooksLike || '',
            doneLooksLikeChange: project.doneLooksLikeChange || null,
            latestUpdate,
            latestUpdateAt,
            goalFlag: project.goalFlag || null,
            canFlag: true,
            readOnly: Boolean(state?.isReadOnly),
            editor: state?.progress?.goalEditor || null,
          })}
          ${waiting > 0 || project.needs.length > 0 ? `<p class="pr-meta pr-summary-meta">${waiting > 0 ? `<span>${waiting} waiting</span>` : ''}${project.needs.length > 0 ? `<span class="pr-tag is-you">${project.needs.length} for you</span>` : ''}${dueTag(project.due, now)}</p>` : ''}
          ${project.steps.length ? `<ol class="pr-steps">${project.steps.map((s) => renderStepRow(s, now)).join('')}</ol>` : '<p class="pr-quiet">No steps listed in STATUS.md yet.</p>'}
          ${project.problems?.length ? `
            <div class="pr-problems">
              <p>${escapeHtml(PROGRESS_COPY.problemsHeading)}</p>
              <ul>${project.problems.map((p) => `<li>${p.line ? `Line ${p.line}: ` : ''}${escapeHtml(p.reason)}</li>`).join('')}</ul>
            </div>` : ''}
          <div class="pr-project-foot">
            <span>${footParts.join(' · ')}</span>
            <button type="button" class="pr-link-btn" data-action="progress-remove" data-id="${escapeHtml(project.id)}">Remove folder</button>
          </div>
        </div>` : ''}
    </article>`;
}

/** One quiet, non-expandable row for a followed folder that has no STATUS.md yet. */
function renderNotStartedCard(project, threads, state, now) {
  return `
    <article class="pr-card pr-not-started-card" data-project-id="${escapeHtml(project.id)}">
      <div class="pr-not-started-head">
      <div class="pr-ns-left">
        <span class="pr-ns-icon" aria-hidden="true">${iconSvg('folder', 18)}</span>
        <div class="pr-ns-text">
          <h3 class="pr-ns-title">${escapeHtml(project.title)}</h3>
          <p class="pr-ns-sub">${escapeHtml(PROGRESS_COPY.notStartedNote)}</p>
        </div>
      </div>
      <div class="pr-ns-actions">
        <button type="button" class="btn pr-ns-ask" data-action="progress-ask-start" data-id="${escapeHtml(project.id)}">${escapeHtml(PROGRESS_COPY.notStartedAction)}</button>
        <button type="button" class="icon-btn pr-card-dots" data-action="progress-card-menu" data-id="${escapeHtml(project.id)}" aria-haspopup="menu" aria-label="${escapeHtml(`More for ${project.title}`)}" title="More">${iconSvg('dots', 17)}</button>
      </div>
      </div>
      ${renderThreads(threads, state, now)}
    </article>`;
}

function renderNotStartedSection(notStartedProjects, byProject, state, now) {
  if (!notStartedProjects.length) return '';
  const needsRule = notStartedProjects.filter((p) => !p.rules?.hasRule);
  return `
    <section class="pr-section pr-not-started" aria-label="${escapeHtml(PROGRESS_COPY.notStartedHeading)}">
      <div class="pr-sec-head">
        <div class="pr-sec-title"><h2>${escapeHtml(PROGRESS_COPY.notStartedHeading)}</h2><span class="pr-count">${notStartedProjects.length}</span></div>
      </div>
      ${renderRulesOfferLine(needsRule)}
      <div class="pr-rows">
        ${notStartedProjects.map((p) => renderNotStartedCard(p, byProject.get(p.id) || [], state, now)).join('')}
      </div>
    </section>`;
}

function renderBoardView(projects, now) {
  const columns = [
    ['To do', ['todo']],
    ['In progress', ['now']],
    ['Waiting', ['waiting']],
    ['Done, not checked', ['done']],
    ['Tested or confirmed', ['tested', 'confirmed']],
  ];
  return `<div class="pr-columns">${columns.map(([title, states]) => {
    const cards = stepsByStates(projects, states);
    return `
      <div class="pr-column">
        <h3>${escapeHtml(title)} <span class="pr-count">${cards.length}</span></h3>
        ${cards.length ? cards.map((step) => `
          <div class="pr-card pr-mini">
            <p class="pr-step-title">${escapeHtml(step.title)}</p>
            ${step.for ? `<p class="pr-step-detail">Waiting for: ${escapeHtml(step.for)}</p>` : ''}
            ${step.proof ? `<p class="pr-step-detail">${escapeHtml(step.proof)}</p>` : ''}
            <p class="pr-meta"><span>${escapeHtml(step.project)}</span>${step.by ? `<span>${escapeHtml(step.by)}</span>` : ''}${dueTag(step.due, now)}</p>
          </div>`).join('') : '<p class="pr-quiet">None</p>'}
      </div>`;
  }).join('')}</div>`;
}

function renderHelpPanel(promptText) {
  return `
    <section class="pr-card pr-panel" aria-label="How Projects works">
      <div class="pr-panel-head">
        <div>
          <h2>How this works</h2>
          <p class="pr-panel-note">Each project folder keeps one plain Markdown file called <code>STATUS.md</code>. Counterphase reads that file and only writes to <code>CLAUDE.md</code> or <code>AGENTS.md</code> if you choose to add the rule. Copy the instructions below for any agent.</p>
          <p class="pr-panel-note">${escapeHtml(PROGRESS_COPY.codexNote)}</p>
        </div>
        <button type="button" class="btn-primary" data-action="progress-copy-prompt">Copy instructions</button>
      </div>
      <pre class="pr-prompt"><code>${escapeHtml(promptText || '')}</code></pre>
    </section>`;
}

export const PROJECTS_LOCAL_NOTE = 'Counterphase looks for project folders on this computer. It reads updates from the folders you add. If you share Projects and your agent uses a cloud model, the project details it reads are sent to the cloud.';

function renderFoldersPanel(data, ui) {
  if (data.on === false) return `<section class="pr-card pr-panel" aria-label="Project folders">
    <div class="pr-panel-head"><div><h2>Project folders</h2><p class="pr-panel-note">Follow a folder’s STATUS.md to see its goals, steps and decisions.</p></div>
    <button type="button" class="btn" data-action="toggle-module" data-id="progress">Enable folder tracking</button></div>
  </section>`;
  const checked = data.shareWithAgent ? 'checked' : '';
  return `
    <section class="pr-card pr-panel" aria-label="Project folders and privacy">
      <div class="pr-panel-head">
        <div>
          <h2>Project folders</h2>
          <p class="pr-panel-note">${PROJECTS_LOCAL_NOTE}</p>
        </div>
        <button type="button" class="btn" id="progress-discover-folders" data-action="open-project-chooser" ${ui.busy ? 'disabled' : ''}>Choose project folders</button>
      </div>
      <form id="progress-add-form" class="pr-add-form">
        <label class="sr-only" for="progress-folder-input">Folder path</label>
        <input id="progress-folder-input" name="folder" type="text" placeholder="/path/to/your/project" autocomplete="off" ${ui.busy ? 'disabled' : ''}>
        <button type="submit" class="btn-primary" ${ui.busy ? 'disabled' : ''}>Add folder</button>
      </form>
      ${ui.error ? `<p class="pr-error" role="alert">${escapeHtml(ui.error)}</p>` : ''}
      <label class="pr-share-row">
        <input type="checkbox" data-action="progress-share" ${checked} ${ui.busy ? 'disabled' : ''}>
        <span>
          <strong>Let your agent read Projects</strong>
          <em>Projects stay private until you switch this on.</em>
        </span>
      </label>
    </section>`;
}

/** Local-only folder chooser dialog. Never sends folder names or paths to any AI. */
export function renderProjectChooser(state) {
  const chooser = state.progress?.chooser;
  if (!chooser?.isOpen) return '';
  const available = (chooser.folders || []).filter((one) => !one.isAdded);
  const alreadyAdded = (chooser.folders || []).length - available.length;
  let content = '';
  if (chooser.isLoading) {
    content = '<p class="pr-chooser-empty" role="status">Looking for project folders on this computer…</p>';
  } else if (!available.length) {
    content = `<p class="pr-chooser-empty">${alreadyAdded ? 'All project folders found on this computer are already in Projects.' : 'No project folders were found in your home folder. You can still add a folder path yourself in Projects.'}</p>`;
  } else {
    const rows = available.map((folder, index) => `
      <li class="pr-chooser-row">
        <label class="pr-chooser-pick">
          <input type="checkbox" name="pick" value="${index}" />
          <span class="pr-chooser-name">${escapeHtml(folder.name)}</span>
        </label>
        <input type="text" class="pr-chooser-path" name="path-${index}" value="${escapeHtml(folder.path)}" aria-label="Folder path for ${escapeHtml(folder.name)}" autocomplete="off" spellcheck="false" />
        ${folder.hasStatus ? '' : '<p class="pr-chooser-missing">No project status file yet. You can add one later.</p>'}
      </li>`).join('');
    content = `<ul class="pr-chooser-list">${rows}</ul>`;
  }
  return `
    <div class="overlay" data-action="close-project-chooser" data-closed>
      <div class="overlay-card project-chooser" role="dialog" aria-modal="true" aria-labelledby="project-chooser-title" data-closed>
        <header class="overlay-head">
          <h2 id="project-chooser-title" tabindex="-1">Choose project folders</h2>
          <button type="button" class="icon-btn" data-action="close-project-chooser" aria-label="Close" title="Close (Esc)">${iconSvg('close', 17)}</button>
        </header>
        <form id="project-chooser-form" class="pr-chooser-form">
          <div class="overlay-body pr-chooser-body">
            <p class="pr-chooser-note">${PROJECTS_LOCAL_NOTE}</p>
            ${chooser.error ? `<p class="pr-error" role="alert">${escapeHtml(chooser.error)}</p>` : ''}
            ${content}
          </div>
          <footer class="pr-chooser-foot">
            ${available.length ? `<button type="submit" class="btn is-first" ${chooser.isAdding ? 'disabled' : ''}>${chooser.isAdding ? 'Adding…' : 'Add selected projects'}</button>` : ''}
            <button type="button" class="btn" data-action="close-project-chooser">Not now</button>
          </footer>
        </form>
      </div>
    </div>`;
}

/**
 * Self-contained Projects section (own heading, state and /api/progress/* routes).
 * Designed so another section (such as "Your tasks") can sit above it on the same page.
 */
function overviewSection(title, icon, count, cards, cls = '') {
  return `<section class="pr-section" aria-label="${title}">
    <div class="pr-sec-head"><h2>${iconSvg(icon, 16)} ${title}</h2><span class="pr-count">${count}</span></div>
    <div class="pr-rows ${cls}">${cards}</div>
  </section>`;
}

export function renderProgressSection(state, { programme = '', work = '', threadData = null } = {}) {
  const data = state.server?.progress || { folders: [], projects: [], shareWithAgent: false, checkedAt: 0, prompt: '' };
  const ui = state.progress;
  const now = Date.now();
  const projects = data.projects || [];
  const notStartedProjects = projects.filter(isNotStartedProject);
  const startedProjects = projects.filter((p) => !isNotStartedProject(p));
  const waiting = waitingInOrder(startedProjects);
  const finished = finishedLately(startedProjects, now);
  const recentStartedWithoutRule = startedProjects.filter(
    (p) => (ui.recentAddedIds || []).includes(p.id) && !p.rules?.hasRule,
  );
  const matchedQuestionIds = new Set();
  const needsByProject = new Map();
  for (const need of needsInOrder(startedProjects)) {
    if (!needsByProject.has(need.projectId)) needsByProject.set(need.projectId, []);
    needsByProject.get(need.projectId).push(need);
  }
  const { byProject, groups, unassigned, notes } = threadData || projectThreads(state, projects);
  const renderDiscovered = group => `
    <article class="pr-card source-project" data-closed data-key="source-${escapeHtml(group.id)}">
      <h3>${escapeHtml(group.title)}</h3>
      <p class="pr-overview-note">No project plan recorded.${group.threads[0].at ? ` Last thread activity ${escapeHtml(ago(group.threads[0].at, now))}.` : ''}</p>
      ${renderThreads(group.threads, state, now)}
    </article>`;
  const sourceNeeds = groups.filter(group => group.threads.some(thread => thread.needsYou));
  const sourceActive = groups.filter(group => !sourceNeeds.includes(group) && group.threads.some(threadWorking));
  const sourceCards = groups.filter(group => !sourceNeeds.includes(group) && !sourceActive.includes(group)).map(renderDiscovered).join('');
  const unassignedThreads = renderThreads(unassigned, state, now, `Unassigned threads (${unassigned.length})`);
  const sources = state.server?.sessions && !state.isReadOnly;
  const connected = state.server?.agents && !state.isReadOnly;
  const ordered = projectsInOrder(startedProjects, now);
  const needsYou = ordered.filter(p => needsByProject.has(p.id) || byProject.get(p.id)?.some(thread => thread.needsYou));
  const other = ordered.filter(p => !needsYou.includes(p));
  const active = other.filter(p => p.steps.some(step => step.state === 'now' || step.state === 'waiting') || byProject.get(p.id)?.some(threadWorking));
  const upcoming = other.filter(p => !active.includes(p) && p.steps.length && p.steps.every(step => step.state === 'todo'));
  const remaining = other.filter(p => !active.includes(p) && !upcoming.includes(p));
  const cards = (list, slim = false) => list.map(p => renderProjectCard(p, now, ui.openIds, state, byProject.get(p.id) || [], {
    needs: needsByProject.get(p.id), matchedIds: matchedQuestionIds, slim,
  })).join('');
  const board = ui.view === 'board';
  const needsCount = needsYou.length + sourceNeeds.length;
  const needsHtml = needsCount ? overviewSection('Needs you', 'ask', needsCount, cards(needsYou) + sourceNeeds.map(renderDiscovered).join(''), 'pr-attention-cards') : '';
  const agentItemsHtml = renderAgentProgressItems(state, now, matchedQuestionIds);
  const viewSwitch = startedProjects.length ? `<div class="pr-switch" role="group" aria-label="Project view">
    <button type="button" data-action="progress-view" data-view="rows" aria-pressed="${!board}">Overview</button>
    <button type="button" data-action="progress-view" data-view="board" aria-pressed="${board}">Board</button>
  </div>` : '';
  const goingOnNowHtml = [
    board && renderBoardView(startedProjects, now),
    ((!board && active.length) || sourceActive.length) && overviewSection('In progress', 'projects', (board ? 0 : active.length) + sourceActive.length,
      (board ? '' : cards(active)) + sourceActive.map(renderDiscovered).join(''), 'pr-overview-grid'),
    !board && upcoming.length && overviewSection('Upcoming', 'clock', upcoming.length, cards(upcoming, true)),
    !board && remaining.length && overviewSection('Other followed folders', 'folder', remaining.length, cards(remaining)),
  ].filter(Boolean).join('');
  const workingCount = startedProjects.filter(p => !needsYou.includes(p) &&
    (p.steps.some(step => step.state === 'now') || byProject.get(p.id)?.some(threadWorking))).length +
    groups.filter(group => !sourceNeeds.includes(group) && group.threads.some(threadWorking)).length;
  const status = [
    needsCount && `${needsCount} ${needsCount === 1 ? 'project needs' : 'projects need'} you.`,
    workingCount && `${workingCount} in progress.`,
  ].filter(Boolean).join(' ');
  const waitingHtml = waiting.length
    ? `
        <section class="pr-section" aria-label="Waiting">
          <div class="pr-sec-head"><h2>Waiting</h2><span class="pr-count">${waiting.length}</span></div>
          ${renderShortList('queue', waiting.map((step) => `
              <li>
                <p class="pr-step-title">${escapeHtml(step.title)}</p>
                <p class="pr-step-detail">Waiting for: ${escapeHtml(step.for || 'nobody wrote down why')}</p>
                <p class="pr-meta"><span>${escapeHtml(step.project)}</span>${step.by ? `<span>${escapeHtml(step.by)}</span>` : ''}${dueTag(step.due, now)}</p>
              </li>`), 5, ui.expandedLists, (inner) => `<ul class="pr-list pr-card">${inner}</ul>`)}
        </section>`
    : '';
  const notStartedHtml = renderNotStartedSection(notStartedProjects, byProject, state, now);
  const finishedHtml = finished.length
    ? `
        <section class="pr-section" aria-label="Finished lately">
          <div class="pr-sec-head"><h2>Finished in the last 7 days</h2><span class="pr-count">${finished.length}</span></div>
          ${renderShortList('finished', finished.map((step) => `
              <li>
                <div class="pr-fin-row">
                  <div>
                    <p class="pr-step-title">${escapeHtml(step.title)}</p>
                    <p class="pr-step-detail">${escapeHtml(step.proof || 'Not checked by anyone else yet')}</p>
                    <p class="pr-meta"><span>${escapeHtml(step.project)}</span><span>${escapeHtml(when(step, now))}</span></p>
                  </div>
                  ${stateBadge(step.state)}
                </div>
              </li>`), 5, ui.expandedLists, (inner) => `<ul class="pr-list pr-card">${inner}</ul>`)}
        </section>`
    : '';
  const hasAnySection = Boolean(programme || work || sourceCards || sourceActive.length || unassignedThreads || needsHtml || agentItemsHtml || goingOnNowHtml || waitingHtml || notStartedHtml || finishedHtml);
  const showFolders = ui.showFolders || !hasAnySection;

  return `
    <section class="pr-part" aria-label="Projects">
      <header class="pr-top">
        <div>
          <h1>Projects</h1>
          ${status ? `<p class="pr-overview-status">${escapeHtml(status)}</p>` : ''}
          ${data.checkedAt ? `<p class="pr-checked" role="status">Checked ${escapeHtml(ago(data.checkedAt, now))}</p>` : ''}
        </div>
        <div class="pr-top-actions">
          ${viewSwitch}
          ${renderSectionRefreshButton(state, 'agents')}
          <button type="button" class="pr-pill-btn" data-action="progress-folders" aria-expanded="${showFolders}">${iconSvg('folder', 15)}<span>Folders</span></button>
          <button type="button" class="pr-pill-btn" data-action="progress-help" aria-expanded="${ui.showHelp}">${iconSvg('note', 15)}<span>How this works</span></button>
        </div>
      </header>

      ${ui.showHelp ? renderHelpPanel(data.prompt) : ''}
      ${showFolders ? renderFoldersPanel(data, ui) : ''}
      ${renderSectionRefreshStatus(state, 'agents')}
      ${renderRulesOfferLine(recentStartedWithoutRule)}
      ${needsHtml}${agentItemsHtml}${programme}${goingOnNowHtml}${waitingHtml}${notStartedHtml}${work}
      ${sourceCards ? `<section class="pr-section" data-closed aria-label="Projects from your apps"><div class="pr-sec-head"><h2>Projects from your apps</h2></div><div class="pr-rows">${sourceCards}</div></section>` : ''}
      ${unassignedThreads}
      ${finishedHtml}
      ${hasAnySection ? '' : `<section class="pr-card pr-empty">
        <h2>No projects yet</h2>
        <p>Add a folder or turn on a project source to see work here.</p>
      </section>`}
      ${sources ? `<details class="pr-card pr-source-options" data-key="project-sources" data-closed>
        <summary>Project sources</summary>
        ${notes.length ? `<ul class="pr-source-notes" role="status">${notes.map(note => `<li>${escapeHtml(note)}</li>`).join('')}</ul>` : ''}
        ${renderSessionSettings(state)}
      </details>` : ''}
      ${connected ? `<details class="pr-card pr-source-options" data-key="connected-agents" data-closed>
        <summary>Connected agents</summary>${renderAgents(state)}
      </details>` : ''}
    </section>`;
}

export function renderProgress(state, options) {
  return `<div class="pr-page${state.progress.view === 'board' ? ' is-wide' : ''}">${renderProgressSection(state, options)}</div>`;
}
