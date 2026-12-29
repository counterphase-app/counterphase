/** Projects overview, programme details and archive. Data comes from the existing person-only snapshots. */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { ago } from '../progress/model.js';
import { renderProject as renderWorkProject, renderTask } from '../work/views.js';
import { projectThreads, renderThreads } from './threads.js';
import { renderProgress } from '../progress/views.js';
import { splitAttention } from './model.mjs';
import { PAGE_COPY } from './page.mjs';
import {
  hasProjectStatus,
  renderAttentionSection,
  renderNotStartedGroup,
  SUMMARY_COPY,
} from './summary-view.mjs';
import { renderStreamsForProject } from './streams-view.mjs';
import { createProjectsPageState } from './state.mjs';

import { ARCHIVE_COPY, renderArchiveSection } from './archive-view.mjs';

export { ARCHIVE_COPY };

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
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

function projectName(project) {
  return hasText(project?.name) ? project.name : (hasText(project?.id) ? project.id : '');
}

/**
 * Normalises the Projects page UI slice without dropping the Run 4 archive
 * fields, which `createProjectsPageState` does not know about until Run 4
 * lands. Reads them defensively so the page renders both before and after.
 */
function normalizeUi(ui) {
  const base = createProjectsPageState(ui);
  const source = isObjectLike(ui) ? ui : {};
  return {
    ...base,
    archiveQuery: typeof source.archiveQuery === 'string' ? source.archiveQuery : '',
    pendingRestoreId: hasText(source.pendingRestoreId) ? source.pendingRestoreId : null,
  };
}

/* ------------------------------------------------------------------ *
 * Summary fields — mirrors the private field renderers in summary-view.mjs
 * so a project card can host an expand toggle and its streams body.
 * ------------------------------------------------------------------ */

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

function renderMilestones(project) {
  const milestones = asArray(project.milestones);
  if (!milestones.length) return '';
  return `<div class="pr-milestones">${milestones.map(({ title, checks }) => {
    const met = checks.filter(check => check.met).length;
    return `<section class="pr-milestone">
      <div class="pr-sec-head"><h4>${escapeHtml(title)}</h4>
        ${checks.length ? `<small>${met} of ${checks.length} checks met</small>` : ''}</div>
      ${checks.length && checks.length <= 18 ? `<div class="pr-track" aria-hidden="true">${checks.map(check => `<span class="pr-pill${check.met ? ' pr-st-confirmed' : ''}"></span>`).join('')}</div>` : ''}
      ${checks.length ? `<ul class="pr-preview-steps">${checks.map(check => `<li>
          ${iconSvg(check.met ? 'check' : 'clock', 14)}<span>${escapeHtml(check.title || 'Project check')}</span>
          <small>${escapeHtml(check.met ? 'Met' : check.status || 'Pending')}</small>
        </li>`).join('')}</ul>` : '<p class="pr-overview-note">No checklist recorded.</p>'}
    </section>`;
  }).join('')}</div>`;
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

/* ------------------------------------------------------------------ *
 * Active project card with an expand toggle and its streams body.
 * ------------------------------------------------------------------ */

function renderProjectCard(project, readModel, ui, nowIso, state, threads) {
  const name = projectName(project);
  if (!name) return '';

  const streams = renderStreamsForProject(project, readModel, ui, { nowIso });
  const hasStreams = streams.length > 0;
  const expanded = hasStreams && ui.expandedProjectId === project.id;

  const fields = [
    renderGoals(project),
    renderNextMilestone(project),
    renderMilestones(project),
    renderRunningTasks(project),
    renderReportedDoneTasks(project),
    renderLatestChange(project, nowIso),
    renderFreshness(project, nowIso),
  ].filter(Boolean).join('');

  return `
    <article class="pr-card pr-project-summary" data-project-id="${escapeHtml(project.id)}">
      <div class="pr-project-row">
        <button type="button" class="pr-project-head" data-action="projects-expand" data-id="${escapeHtml(project.id)}" aria-expanded="${expanded}">
          <div class="pr-project-left">
            <div class="pr-project-titles">
              <h3>${escapeHtml(name)}</h3>
              ${hasText(project.status) ? `<p class="pr-project-sub">${escapeHtml(project.status)}</p>` : ''}
            </div>
          </div>
          <div class="pr-project-right">
            ${hasStreams ? `<span class="pr-chevron" aria-hidden="true">${iconSvg(expanded ? 'down' : 'forward', 14)}</span>` : ''}
          </div>
        </button>
      </div>
      ${fields ? `<div class="pr-project-body">${fields}</div>` : ''}
      ${threads?.length ? renderThreads(threads, state, toMs(nowIso)) : ''}
      ${expanded ? streams : ''}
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

function renderActiveProjectsSection(active, readModel, ui, options) {
  const list = orderProjects(active, options.agentOrder);
  const rows = list.map((project) => renderProjectCard(project, readModel, ui, options.nowIso, options.state, options.byProject?.get(`programme:${project.id}`))).filter(Boolean).join('');
  if (!rows) return '';
  return `
    <section class="pr-section pr-active-projects" aria-label="${escapeHtml(SUMMARY_COPY.activeProjectsHeading)}">
      <div class="pr-sec-head"><h2>${escapeHtml(SUMMARY_COPY.activeProjectsHeading)}</h2><span class="pr-count">${list.length}</span></div>
      <div class="pr-rows">${rows}</div>
    </section>`;
}

/* ------------------------------------------------------------------ *
 * Legacy work rows + honest unavailable state.
 *
 * In live production the server returns `projects: null` and the page is
 * composed from the already-authorised legacy progress/work snapshots plus
 * the honest `unavailable` flags. `renderProgress(state)` already renders the
 * progress (STATUS.md) rows, so only the flat work tasks and projects are
 * rendered here — never re-rendered, never joined to progress or to each
 * other by name, and never given an invented count or grant.
 * ------------------------------------------------------------------ */

/** Run 5 legacy work placeholders; Comms will replace them. */
export const LEGACY_WORK_COPY = Object.freeze({
  projectsHeading: 'Projects reported by agents',
  tasksHeading: 'Tasks',
});

function renderWorkMeta(fields) {
  const parts = fields.filter((field) => hasText(field)).map((field) => `<span>${escapeHtml(field)}</span>`);
  return parts.length ? `<p class="pr-meta">${parts.join('')}</p>` : '';
}

function renderLegacyWorkProject(project) {
  const title = hasText(project?.title) ? project.title : '';
  if (!title) return '';
  const meta = renderWorkMeta([
    hasText(project?.from) ? project.from : '',
    hasText(project?.due) ? project.due : '',
  ]);
  return `
    <article class="pr-card pr-work-project" data-work-project-id="${escapeHtml(project.id)}">
      <div class="pr-project-titles">
        <h3>${escapeHtml(title)}</h3>
        ${hasText(project.state) ? `<p class="pr-project-sub">${escapeHtml(project.state)}</p>` : ''}
      </div>
      ${meta}
    </article>`;
}

function renderLegacyWorkTask(task) {
  const title = hasText(task?.title) ? task.title : '';
  if (!title) return '';
  const meta = renderWorkMeta([
    hasText(task?.project) ? task.project : '',
    hasText(task?.due) ? task.due : '',
    hasText(task?.from) ? task.from : '',
  ]);
  return `
    <article class="pr-card pr-work-task" data-work-task-id="${escapeHtml(task.id)}">
      <div class="pr-project-titles">
        <h3>${escapeHtml(title)}</h3>
        ${hasText(task.state) ? `<p class="pr-project-sub">${escapeHtml(({ todo: 'To do', doing: 'In progress', done: 'Done', waiting: 'Waiting' })[task.state] || task.state)}</p>` : ''}
      </div>
      ${meta}
    </article>`;
}

function renderLegacyWorkProjects(work, state, byProject, now) {
  const live = new Map(asArray(state.server?.work?.projects).map(project => [project.id, project]));
  const rows = asArray(work?.projects).map(project => {
    const record = live.get(project.id);
    if (!record || state.isReadOnly) return renderLegacyWorkProject(project);
    const threads = byProject.get(`work:${project.id}`) || [];
    return `<article class="pr-card" data-key="work-project-${escapeHtml(project.id)}"><ul class="work-list pr-work-list">${renderWorkProject(state, record, now, { overview: true })}</ul>${renderThreads(threads, state, now)}</article>`;
  }).filter(Boolean).join('');
  if (!rows) return '';
  return `
    <section class="pr-section pr-work-projects" aria-label="${escapeHtml(LEGACY_WORK_COPY.projectsHeading)}">
      <div class="pr-sec-head"><h2>${escapeHtml(LEGACY_WORK_COPY.projectsHeading)}</h2></div>
      <div class="pr-rows">${rows}</div>
    </section>`;
}

function renderLegacyWorkTasks(work, state) {
  const live = new Map(asArray(state.server?.work?.tasks).map(task => [task.id, task]));
  const rows = asArray(work?.tasks).filter(task => task?.assignee !== 'person').map(task => {
    const record = live.get(task.id);
    return record && !state.isReadOnly
      ? `<ul class="pr-card work-list pr-work-list" data-key="work-task-${escapeHtml(task.id)}">${renderTask(state, record)}</ul>`
      : renderLegacyWorkTask(task);
  }).filter(Boolean).join('');
  if (!rows) return '';
  return `
    <section class="pr-section pr-work-tasks" aria-label="${escapeHtml(LEGACY_WORK_COPY.tasksHeading)}">
      <div class="pr-sec-head"><h2>${escapeHtml(LEGACY_WORK_COPY.tasksHeading)}</h2></div>
      <div class="pr-rows">${rows}</div>
    </section>`;
}

/** Renders the flat legacy work page (projects then tasks); empty means hidden. */
function renderLegacyWorkPage(legacy, state, byProject, now) {
  const work = isObjectLike(legacy) ? legacy.work : null;
  const sections = [
    renderLegacyWorkProjects(work, state, byProject, now),
    renderLegacyWorkTasks(work, state),
  ].filter(Boolean);
  return sections.length ? `<div class="pr-part-group">${sections.join('')}</div>` : '';
}

/**
 * Honest missing-state notes for the version-2 read model, using the existing
 * page placeholders. Rendered only when the server actually reports the flag;
 * no count is invented and no grant is claimed.
 */
function renderUnavailableNotices(unavailable) {
  const flags = isObjectLike(unavailable) ? unavailable : {};
  const notices = [];
  if (flags.goalCounts === true) notices.push(PAGE_COPY.goalCountsUnavailable);
  if (flags.coverage === true) notices.push(PAGE_COPY.coverageMissing);
  if (!notices.length) return '';
  return `<div class="pr-unavailable" role="status">${notices.map((text) => `<p class="pr-meta">${escapeHtml(text)}</p>`).join('')}</div>`;
}

/* ------------------------------------------------------------------ *
 * Public composition.
 * ------------------------------------------------------------------ */

/**
 * Renders the version-2 Projects page body from a read model: decisions first,
 * blockers second, active projects (with streams) third, "Not started" group
 * fourth and the archive last. No model call, no fetch, no T3 access.
 *
 * @param {object} [readModel] output of `normalizeProjectActivity`
 * @param {{ nowIso?: string, agentOrder?: string[] | null, ui?: object | null }} [options]
 * @returns {string}
 */
export function renderProjectsPageBody(readModel = {}, options = {}) {
  const model = isObjectLike(readModel) ? readModel : {};
  const nowIso = options.nowIso ?? new Date().toISOString();
  const ui = normalizeUi(options.ui);
  const projects = asArray(model.projects);
  // Archived projects live only in the archive section, never in the active or
  // "Not started" lists, so they are excluded from the summary split here.
  const restored = new Set(options.restoredIds ?? []);
  const moved = (p) => p.status === 'archived' && restored.has(p.id);
  const active = projects.filter((p) => hasProjectStatus(p) && (p.status !== 'archived' || moved(p)))
    .map((p) => moved(p) ? { ...p, status: '' } : p);
  const archive = { ...model, projects: projects.filter((p) => !moved(p)) };
  const notStarted = projects.filter((project) => !hasProjectStatus(project));

  const sections = [
    renderAttentionSection(splitAttention(model), nowIso),
    renderActiveProjectsSection(active, model, ui, { nowIso, agentOrder: options.agentOrder ?? null, state: options.state, byProject: options.byProject }),
    renderNotStartedGroup(notStarted, { nowIso, agentOrder: options.agentOrder ?? null, state: ui }),
    renderArchiveSection(archive, { nowIso, archiveQuery: ui.archiveQuery, pendingRestoreId: ui.pendingRestoreId }),
  ].filter(Boolean);

  return sections.length ? `<div class="pr-part-group">${sections.join('')}</div>` : '';
}

/** Composes the Projects overview from the current server snapshot. */
export function renderProjectsPageView(state = {}) {
  const page = state.projectsPage;
  const readModel = isObjectLike(page) ? page.readModel : null;
  const ui = isObjectLike(page) ? page.ui : null;
  const legacy = isObjectLike(page) ? page.legacy : null;
  const unavailable = isObjectLike(page) ? page.unavailable : {};
  const nowIso = new Date().toISOString();
  const activeProgrammeIds = new Set(asArray(readModel?.projects)
    .filter(project => hasProjectStatus(project) && project.status !== 'archived').map(project => project.id));
  const references = [
    ...asArray(readModel?.streams).filter(stream => activeProgrammeIds.has(stream.projectId))
      .map(stream => [`programme:${stream.projectId}`, stream.sourceLinks || []]),
    ...asArray(state.server?.work?.projects).filter(project => legacy?.work?.projects?.some(row => row.id === project.id))
      .map(project => [`work:${project.id}`, [project.link]]),
  ];
  const threadData = projectThreads(state, state.server?.progress?.projects || [], references);
  const v2 = renderProjectsPageBody(readModel ?? {}, { nowIso, ui, restoredIds: page?.restoredIds, state, byProject: threadData.byProject });
  const notices = v2 ? renderUnavailableNotices(unavailable) : '';
  const work = renderLegacyWorkPage(legacy, state, threadData.byProject, toMs(nowIso));
  return renderProgress(state, { programme: v2 + notices, work, threadData });
}

export function renderProjectsPage(state = {}) {
  return renderProjectsPageView(state);
}
