/**
 * Projects page (slice 4 page) — synchronous render helpers for the summary.
 *
 * All user/data text is escaped with `escapeHtml`; the only unescaped text is
 * trusted copy constants and fixed markup. These helpers perform no I/O, no
 * model call and no network fetch.
 */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { ago } from '../progress/model.js';
import { PROGRESS_COPY } from '../progress/copy.js';

/** Placeholders for wording Comms will replace. See PLACEHOLDERS-projects-page-r2.md. */
export const SUMMARY_COPY = Object.freeze({
  decisionsHeading: 'Decisions needed',
  blockersHeading: 'Blockers',
  activeProjectsHeading: 'Active projects',
  nextMilestone: 'Next milestone',
  runningTasks: 'Tasks in progress',
  latestChange: 'Latest change',
  freshness: 'Last updated',
  noChecklistYet: 'No checklist yet',
  partiallyPlanned: 'Partly planned',
  reportedDoneAwaitingReview: 'Marked done, awaiting review',
});

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/** Returns milliseconds for a numeric timestamp or an ISO-ish string, else null. */
function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function projectName(project) {
  return hasText(project?.name) ? project.name : (hasText(project?.id) ? project.id : '');
}

/** A project counts as "started" when its read-model entry has a status. */
export function hasProjectStatus(project) {
  return hasText(project?.status);
}

/**
 * Normalised per-goal progress text. Unknown denominators and partial known
 * progress use neutral placeholders; complete and not-yet-started checklists
 * keep the existing "N of M steps" pattern.
 */
function goalProgressText(progress) {
  const known = progress?.knownRequiredSteps > 0
    ? progress.knownRequiredSteps
    : progress.knownMilestones;
  const completed = progress?.knownRequiredSteps > 0
    ? progress.completedRequiredSteps
    : progress.completedMilestones;

  if (progress?.knownStepsUnknown || known === 0 || known === undefined) {
    return SUMMARY_COPY.noChecklistYet;
  }
  if (completed > 0 && completed < known) return SUMMARY_COPY.partiallyPlanned;
  return `${completed || 0} of ${known} steps`;
}

function renderGoal(goal) {
  if (!isObjectLike(goal)) return '';
  const text = hasText(goal.text) ? goal.text : '';
  const progress = goalProgressText(goal.progress);
  if (!text && progress === SUMMARY_COPY.noChecklistYet) return '';
  const textPart = text ? `<span>${escapeHtml(text)}</span>` : '';
  return `<p class="pr-goal"><span class="pr-goal-label">Goal</span>${textPart}<span class="pr-tag">${escapeHtml(progress)}</span></p>`;
}

function renderGoals(project) {
  const goals = asArray(project?.goals);
  if (!goals.length) return '';
  const html = goals.map((goal) => renderGoal(goal)).filter(Boolean).join('');
  return html || '';
}

function renderNextMilestone(project) {
  const milestone = project?.nextMilestone;
  if (!isObjectLike(milestone) || !hasText(milestone.label)) return '';
  return `<p class="pr-meta"><span class="pr-goal-label">${escapeHtml(SUMMARY_COPY.nextMilestone)}</span><span>${escapeHtml(milestone.label)}</span></p>`;
}

function renderRunningTasks(project) {
  const tasks = asArray(project?.runningTasks).filter((task) => hasText(task?.title));
  if (!tasks.length) return '';
  const items = tasks.map((task) => {
    const awaitingReview = task.state === 'done';
    const tag = awaitingReview
      ? ` <span class="pr-tag">${escapeHtml(SUMMARY_COPY.reportedDoneAwaitingReview)}</span>`
      : '';
    return `<span>${escapeHtml(task.title)}${tag}</span>`;
  });
  return `<p class="pr-meta"><span class="pr-goal-label">${escapeHtml(SUMMARY_COPY.runningTasks)}</span>${items.join('')}</p>`;
}

function renderReportedDoneTasks(project) {
  const tasks = asArray(project?.reportedDoneTasks).filter((task) => hasText(task?.title));
  if (!tasks.length) return '';
  const items = tasks.map((task) => (
    `<span>${escapeHtml(task.title)} <span class="pr-tag">${escapeHtml(SUMMARY_COPY.reportedDoneAwaitingReview)}</span></span>`
  ));
  return `<p class="pr-meta">${items.join('')}</p>`;
}

function renderLatestChange(project, nowIso) {
  const change = project?.latestChange;
  if (!isObjectLike(change)) return '';
  const summary = hasText(change.summary) ? change.summary : '';
  const atMs = toMs(change.at);
  const nowMs = toMs(nowIso) ?? Date.now();
  const agoText = atMs !== null ? ago(atMs, nowMs) : '';
  if (!summary && !agoText) return '';
  const parts = [summary ? escapeHtml(summary) : '', agoText ? `<span>${escapeHtml(agoText)}</span>` : ''].filter(Boolean);
  return `<p class="pr-meta"><span class="pr-goal-label">${escapeHtml(SUMMARY_COPY.latestChange)}</span>${parts.join('')}</p>`;
}

function renderFreshness(project, nowIso) {
  const atMs = toMs(project?.latestChange?.at);
  if (atMs === null) return '';
  const nowMs = toMs(nowIso) ?? Date.now();
  return `<p class="pr-meta"><span class="pr-goal-label">${escapeHtml(SUMMARY_COPY.freshness)}</span><span>${escapeHtml(ago(atMs, nowMs))}</span></p>`;
}

function renderActiveProjectRow(project, nowIso) {
  const name = projectName(project);
  if (!name) return '';
  const fields = [
    renderGoals(project),
    renderNextMilestone(project),
    renderRunningTasks(project),
    renderReportedDoneTasks(project),
    renderLatestChange(project, nowIso),
    renderFreshness(project, nowIso),
  ].filter(Boolean).join('');

  return `
    <article class="pr-card pr-project-summary" data-project-id="${escapeHtml(project.id)}">
      <div class="pr-project-row">
        <div class="pr-project-left">
          <div class="pr-project-titles">
            <h3>${escapeHtml(name)}</h3>
            ${hasText(project.status) ? `<p class="pr-project-sub">${escapeHtml(project.status)}</p>` : ''}
          </div>
        </div>
      </div>
      ${fields ? `<div class="pr-project-body">${fields}</div>` : ''}
    </article>`;
}

function compareLatestDescThenName(a, b) {
  const aAt = toMs(a?.latestChange?.at);
  const bAt = toMs(b?.latestChange?.at);
  const aSort = aAt === null ? -Infinity : aAt;
  const bSort = bAt === null ? -Infinity : bAt;
  if (aSort !== bSort) return bSort - aSort;
  return String(projectName(a)).localeCompare(String(projectName(b)));
}

function orderProjects(projects, agentOrder) {
  const list = projects.slice();
  if (Array.isArray(agentOrder) && agentOrder.length > 0) {
    const index = new Map(agentOrder.map((id, at) => [id, at]));
    list.sort((a, b) => {
      const aIndex = index.has(a?.id) ? index.get(a.id) : Number.MAX_SAFE_INTEGER;
      const bIndex = index.has(b?.id) ? index.get(b.id) : Number.MAX_SAFE_INTEGER;
      if (aIndex !== bIndex) return aIndex - bIndex;
      return compareLatestDescThenName(a, b);
    });
    return list;
  }
  return list.sort(compareLatestDescThenName);
}

function renderAttentionItem(item, nowIso, kind) {
  const name = hasText(item?.projectName) ? item.projectName : '';
  const text = hasText(item?.text) ? item.text : '';
  if (!text && !name) return '';
  const atMs = toMs(item?.at);
  const nowMs = toMs(nowIso) ?? Date.now();
  const agoText = atMs !== null ? ago(atMs, nowMs) : '';
  const metaParts = [
    name ? `<span>${escapeHtml(name)}</span>` : '',
    agoText ? `<span>${escapeHtml(agoText)}</span>` : '',
  ].filter(Boolean).join('');
  return `
    <li class="pr-attention-item pr-attention-${kind}">
      ${text ? `<p class="pr-step-title">${escapeHtml(text)}</p>` : ''}
      ${metaParts ? `<p class="pr-meta">${metaParts}</p>` : ''}
    </li>`;
}

function renderAttentionList(heading, items, nowIso, kind) {
  if (!items.length) return '';
  const rows = items.map((item) => renderAttentionItem(item, nowIso, kind)).filter(Boolean).join('');
  if (!rows) return '';
  return `
    <section class="pr-section pr-attention" aria-label="${escapeHtml(heading)}">
      <div class="pr-sec-head"><h2>${escapeHtml(heading)}</h2><span class="pr-count">${items.length}</span></div>
      <ul class="pr-list pr-card">${rows}</ul>
    </section>`;
}

/**
 * Renders decisions first and blockers second, each only when it has items.
 *
 * @param {{ decisions?: object[], blockers?: object[] }} attention
 * @param {string} [nowIso]
 * @returns {string}
 */
export function renderAttentionSection(attention, nowIso) {
  const decisions = asArray(attention?.decisions);
  const blockers = asArray(attention?.blockers);
  const now = nowIso ?? new Date().toISOString();
  return [
    renderAttentionList(SUMMARY_COPY.decisionsHeading, decisions, now, 'decision'),
    renderAttentionList(SUMMARY_COPY.blockersHeading, blockers, now, 'blocker'),
  ].filter(Boolean).join('');
}

/**
 * Renders the active projects summary list. `projects` should already be the
 * started projects; ordering respects `agentOrder`, otherwise newest latest
 * change first then name.
 *
 * @param {object[]} projects
 * @param {{ nowIso?: string, agentOrder?: string[] | null, state?: object | null }} [options]
 * @returns {string}
 */
export function renderActiveProjectsList(projects, options = {}) {
  const list = asArray(projects);
  if (!list.length) return '';
  const nowIso = options.nowIso ?? new Date().toISOString();
  const ordered = orderProjects(list, options.agentOrder ?? null);
  const rows = ordered.map((project) => renderActiveProjectRow(project, nowIso)).filter(Boolean).join('');
  if (!rows) return '';
  return `
    <section class="pr-section pr-active-projects" aria-label="${escapeHtml(SUMMARY_COPY.activeProjectsHeading)}">
      <div class="pr-sec-head"><h2>${escapeHtml(SUMMARY_COPY.activeProjectsHeading)}</h2><span class="pr-count">${ordered.length}</span></div>
      <div class="pr-rows">${rows}</div>
    </section>`;
}

function renderNotStartedCard(project) {
  const name = projectName(project);
  if (!name) return '';
  return `
    <article class="pr-card pr-not-started-card" data-project-id="${escapeHtml(project.id)}">
      <div class="pr-ns-left">
        <span class="pr-ns-icon" aria-hidden="true">${iconSvg('folder', 18)}</span>
        <div class="pr-ns-text">
          <h3 class="pr-ns-title">${escapeHtml(name)}</h3>
          <p class="pr-ns-sub">${escapeHtml(PROGRESS_COPY.notStartedNote)}</p>
        </div>
      </div>
      <div class="pr-ns-actions">
        <button type="button" class="btn pr-ns-ask" data-action="projects-ask-start" data-id="${escapeHtml(project.id)}">${escapeHtml(PROGRESS_COPY.notStartedAction)}</button>
      </div>
    </article>`;
}

/**
 * Renders the "Not started" group for projects with no status.
 *
 * @param {object[]} projects
 * @param {object} [options]
 * @returns {string}
 */
export function renderNotStartedGroup(projects, options = {}) {
  const list = asArray(projects);
  if (!list.length) return '';
  const cards = list.map((project) => renderNotStartedCard(project)).filter(Boolean).join('');
  if (!cards) return '';
  return `
    <section class="pr-section pr-not-started" aria-label="${escapeHtml(PROGRESS_COPY.notStartedHeading)}">
      <div class="pr-sec-head">
        <div class="pr-sec-title"><h2>${escapeHtml(PROGRESS_COPY.notStartedHeading)}</h2><span class="pr-count">${list.length}</span></div>
      </div>
      <div class="pr-rows">${cards}</div>
    </section>`;
}
