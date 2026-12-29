/** Today and Projects in the Brief. Everything in them is only ever text. */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { withMic } from '../../shared/dictation/mic.js';
import { renderDoneLooksLike } from '../../shared/doneLooksLikeView.js';
import { clock } from '../../shared/text.js';
import { ago, dueText, isLate } from '../progress/model.js';
import { groupsOf, leftFrom, projectsOf, showsTaskGoal, tasksOf } from './model.js';
import { findMatchingQuestion, renderProjectResults } from '../messages/views.js';
import { renderSessionProjectRow } from '../sessions/views.js';

const MAX_PROJECTS = 6;
/** An agent can send hundreds. */
const MAX_TASKS = 20;
const button = (action, id, label, about, look = '') => `<button type="button" class="btn ${look}" id="${action}-${escapeHtml(id)}" data-action="${action}" data-id="${escapeHtml(id)}" aria-label="${escapeHtml(`${label}: ${about}`)}">${escapeHtml(label)}</button>`;
const dots = (action, { id, title }) => `<button type="button" class="icon-btn work-dots" id="${action}-${escapeHtml(id)}" data-action="${action}" data-id="${escapeHtml(id)}" aria-haspopup="menu" aria-label="${escapeHtml(`More for ${title}`)}" title="More">${iconSvg('dots', 17)}</button>`;

/** What the agent still has to hear. */
function waitText({ isWaiting, notToldAt, from: sender, keptBy, link, isLine }) {
  const from = keptBy || sender;
  if (isWaiting) return link || isLine ? 'waiting for update' : `Waiting for ${from}`;
  return notToldAt ? `${from} was not told` : '';
}
const renderDue = ({ due }, now) => (due ? `<span class="${isLate({ due }, now) ? 'is-late' : ''}">${escapeHtml(dueText(due, now))}</span>` : '');
/** Each part is HTML already. */
const joined = (parts) => parts.filter(Boolean).join(' · ');

export function renderTask(state, task, { hasTick = true, tools = '' } = {}) {
  const { id, title, project, from, thread, state: at, doneBy, isUnsent } = task;
  const isDone = at === 'done';
  const now = Date.now();
  // A done task waits for nobody, and a name is said once: "Waiting for Ada", not "Ada · Waiting for Ada".
  const wait = isDone && task.isWaiting ? '' : waitText(task);
  const saysName = /^Waiting for /.test(wait) || (isDone && doneBy === 'agent');
  const about = joined([
    isUnsent && '<span class="is-late" role="status">Not saved yet</span>',
    isDone && doneBy === 'agent' ? escapeHtml(`${from} says done`) : '',
    { doing: 'Doing it now', waiting: 'On hold' }[at],
    isDone ? '' : renderDue(task, now),
    project && escapeHtml(project),
    saysName ? (thread ? escapeHtml(thread) : '') : from && escapeHtml(thread ? `${from}, ${thread}` : from),
    escapeHtml(wait),
  ]);
  const canShowDll = showsTaskGoal(task) && Boolean(task.doneLooksLike || task.latestUpdate || task.goalFlag || state.work?.goalEditor?.id === id);
  const dll = canShowDll
    ? renderDoneLooksLike({
      id,
      prefix: 'work',
      doneLooksLike: task.doneLooksLike || '',
      doneLooksLikeChange: task.doneLooksLikeChange || null,
      latestUpdate: task.latestUpdate || '',
      latestUpdateAt: task.latestUpdateAt || null,
      goalFlag: task.goalFlag || null,
      canFlag: Boolean(task.agent),
      readOnly: Boolean(state.isReadOnly || task.isLine),
      editor: state.work?.goalEditor || null,
      compact: true,
    })
    : '';
  const showDll = Boolean(dll);
  return `
    <li class="work-row ${isDone ? 'is-done' : ''}${showDll ? ' has-dll' : ''}" data-key="work-${escapeHtml(id)}">
      ${hasTick ? `<button type="button" role="checkbox" class="work-tick is-${at}" id="tick-${escapeHtml(id)}" data-action="tick-task" data-id="${escapeHtml(id)}" aria-checked="${isDone}" aria-label="${escapeHtml(title)}"><i>${isDone ? iconSvg('check', 13) : ''}</i></button>` : ''}
      <div class="work-text"><b>${escapeHtml(title)}</b>${about ? `<span class="day-sub">${about}</span>` : ''}${dll}</div>
      ${tools || dots('task-menu', task)}
    </li>`;
}
/** The first of them, and how many more there are. @param {string} name   Of the group */
const renderTasks = (state, name, tasks, options) => {
  const isWhole = state.work.open.includes(`all-${name}`) || tasks.length <= MAX_TASKS + 1;
  return `<ul class="work-list">${(isWhole ? tasks : tasks.slice(0, MAX_TASKS)).map((task) => renderTask(state, task, typeof options === 'function' ? options(task) : options)).join('')}</ul>${isWhole ? '' : `<button type="button" class="more" id="work-all-${name}" data-action="fold-work" data-id="all-${name}">${tasks.length - MAX_TASKS} more</button>`}`;
};

const renderFold = (state, name, title, tasks) => {
  if (!tasks.length) return '';
  const isOpen = state.work.open.includes(name);
  return `
    <button type="button" class="work-fold" id="work-fold-${name}" data-action="fold-work" data-id="${name}" aria-expanded="${isOpen}"><span class="group-chevron">${iconSvg('down', 15)}</span>${title}<em>${tasks.length}</em></button>
    ${isOpen ? renderTasks(state, name, tasks) : ''}`;
};

/** Suggested by an agent, so the person decides first. */
const proposalTools = (one) => `<span class="work-acts">${button('drop-proposal', one.id, 'Drop', one.title)}${button('keep-proposal', one.id, 'Keep', one.title, 'is-on')}</span>`;

/** A tick that counts for none of them, because the list changed. */
const renderLost = ({ server: { work: { list } } }) => (list?.lost?.length ? `<ul class="work-list">${list.lost.map(({ id, title }) => `
    <li class="work-row" data-key="lost-${escapeHtml(id)}"><span class="work-text"><b>${escapeHtml(title ? `Which “${title}” did you change?` : 'Which task in your list did you change?')}</b><span class="day-sub">Your list changed since, and it is not certain which one it was. So it counts for none. Do it again.</span></span><span class="work-acts">${button('forget-lost', id, 'OK', title || 'A task in your list')}</span></li>`).join('')}</ul>` : '');

/** Whether the person has tasks here at all. */
export const hasTasks = (state) => Boolean(state.server?.work?.hasTasks);
/** Whether the person chose tasks and projects (in setup, Settings or Modules). */
export const wantsWork = (state) => Boolean(state.server?.work?.isOn || state.server?.progress?.on);

/** Confirmation line for the latest task stored by an agent today. */
function renderLastAdded(lastAdded) {
  if (!lastAdded?.agent || !lastAdded?.title || !Number.isFinite(lastAdded?.at)) return '';
  return `<p class="work-confirmed" role="status">${escapeHtml(`${lastAdded.agent} added “${lastAdded.title}” at ${clock(lastAdded.at)}`)}</p>`;
}

/** @param {(head: { note: string }) => string} renderHead @param {{ excludeTaskIds?: Set<string> }} [options] */
export function renderToday(state, renderHead, { excludeTaskIds } = {}) {
  if (!hasTasks(state)) return '';
  const groups = groupsOf(state);
  const keep = (list) => (excludeTaskIds?.size ? list.filter((one) => !excludeTaskIds.has(one.id)) : list);
  const proposed = keep(groups.proposed);
  const left = keep(groups.left);
  const today = keep(groups.today);
  const week = keep(groups.week);
  const later = keep(groups.later);
  const done = today.filter(({ state: at }) => at === 'done').length;
  if (excludeTaskIds?.size && !proposed.length && !left.length && !today.length && !week.length && !later.length) return '';
  const day = state.server.work.today;
  const days = [...new Set(left.map(({ when }) => when.day))];
  const from = days.length === 1 && left[0].when.span === 'today' ? leftFrom(days[0], day) : 'before';
  const confirmed = renderLastAdded(state.server?.work?.lastAdded);
  return `
    <section class="brief-part" aria-labelledby="part-tasks">
      ${renderHead({ note: today.length ? `${done} of ${today.length} done` : '' })}
      <div class="day-rows work-box">
        ${confirmed}
        ${renderLost(state)}
        ${left.length ? `<h3 class="work-group">Left from ${escapeHtml(from)}</h3>${renderTasks(state, 'left', left, (one) => ({ tools: `<span class="work-acts">${button('task-later', one.id, 'Not today', one.title)}${button('task-today', one.id, 'Today', one.title, 'is-on')}</span>${dots('task-menu', one)}` }))}` : ''}
        ${left.length && today.length ? '<h3 class="work-group">For today</h3>' : ''}
        ${today.length ? renderTasks(state, 'today', today) : left.length ? '' : '<p class="work-empty">No tasks for today.</p>'}
        ${proposed.length ? `<h3 class="work-group">Proposed</h3>${renderTasks(state, 'proposed', proposed, (one) => ({ hasTick: false, tools: proposalTools(one) }))}` : ''}
        ${renderFold(state, 'week', 'This week', week)}
        ${renderFold(state, 'later', 'Later', later)}
        ${state.isReadOnly ? '' : renderAdd(state)}
      </div>
    </section>`;
}

export const renderAdd = ({ work }, label = 'Add a task for today') => `
  <form id="add-task" class="work-add">
    ${withMic(`<input type="text" id="add-task-title" name="title" maxlength="200" autocomplete="off" placeholder="${label}" aria-label="${label}" ${work.error ? 'aria-invalid="true" aria-describedby="add-task-error"' : ''} />`, { ai: false })}
    <button type="submit" class="btn" ${work.isAdding ? 'disabled' : ''}>Add</button>
    ${work.error ? `<p id="add-task-error" class="setting-note is-problem" role="alert">${escapeHtml(work.error)}</p>` : ''}
  </form>`;

const PROJECT_STATES = { waiting: 'Waiting for you', paused: 'Paused', finished: 'Finished' };

export function renderProject(state, project, now, { overview = false } = {}) {
  if (project.isSession) return renderSessionProjectRow(state, project, now);
  const { id, title, now: current, next, needs, state: at, from, heardAt, isQuiet, isFolder, doneBy, statusOutOfDate } = project;
  const heard = heardAt
    ? (isFolder && (statusOutOfDate || isQuiet) ? `Updated ${ago(heardAt, now)} · may be out of date` : `${isQuiet ? 'Last heard ' : ''}${ago(heardAt, now)}`)
    : '';
  const says = at === 'finished' && doneBy === 'agent' ? `${escapeHtml(from)} says finished` : PROJECT_STATES[at];
  const matchedNeed = needs ? findMatchingQuestion(state, title, needs) : null;
  const results = renderProjectResults(state, title);
  const latestUpdate = project.latestUpdate || (overview ? '' : current) || '';
  const latestUpdateAt = project.latestUpdateAt || heardAt || null;
  const showNowLine = Boolean(current && (overview || project.latestUpdate) && current !== project.latestUpdate);
  const dll = renderDoneLooksLike({
    id,
    prefix: isFolder ? 'progress' : 'work',
    doneLooksLike: project.doneLooksLike || '',
    doneLooksLikeChange: project.doneLooksLikeChange || null,
    latestUpdate,
    latestUpdateAt,
    goalFlag: project.goalFlag || null,
    canFlag: isFolder || Boolean(project.agent),
    readOnly: Boolean(state.isReadOnly),
    editor: isFolder ? (state.progress?.goalEditor || null) : (state.work?.goalEditor || null),
    compact: true,
  });
  const metaText = joined([at === 'waiting' ? '' : says, renderDue(project, now), from && escapeHtml(from), heard && `<span class="${!isFolder && isQuiet ? 'is-late' : ''}">${escapeHtml(heard)}</span>`, escapeHtml(waitText(project))]);
  const metaHtml = metaText ? `<span class="day-sub">${metaText}</span>` : '';
  if (isFolder) {
    const head = `
      <span class="work-text">
        <b>${escapeHtml(title)}</b>
        ${(needs && !matchedNeed) || (at === 'waiting' && !matchedNeed) ? `<span class="work-need">${iconSvg('need', 14)}${escapeHtml(needs || PROJECT_STATES.waiting)}</span>` : ''}
        ${showNowLine ? `<span class="work-line"><em>Now</em>${escapeHtml(current)}</span>` : ''}
        ${next ? `<span class="work-line"><em>Next</em>${escapeHtml(next)}</span>` : ''}
      </span>`;
    const opened = `<button type="button" class="work-open" id="project-${escapeHtml(id)}" data-action="progress-open" data-id="${escapeHtml(id)}">${head}${iconSvg('forward', 15)}</button>`;
    return `<li class="work-row is-project ${isQuiet ? 'is-quiet' : ''}" data-key="work-${escapeHtml(id)}"><div class="work-project-col">${opened}${dll}${metaHtml}${results}</div></li>`;
  }
  const text = `
    <div class="work-text">
      <b>${escapeHtml(title)}</b>
      ${(needs && !matchedNeed) || (at === 'waiting' && !matchedNeed) ? `<span class="work-need">${iconSvg('need', 14)}${escapeHtml(needs || PROJECT_STATES.waiting)}</span>` : ''}
      ${showNowLine ? `<span class="work-line"><em>Now</em>${escapeHtml(current)}</span>` : ''}
      ${next ? `<span class="work-line"><em>Next</em>${escapeHtml(next)}</span>` : ''}
      ${dll}
      ${metaHtml}
    </div>`;
  const main = results ? `<div class="work-project-col">${text}${results}</div>` : text;
  return `<li class="work-row is-project ${isQuiet ? 'is-quiet' : ''}" data-key="work-${escapeHtml(id)}">${main}${state.isReadOnly ? '' : at === 'proposed' ? proposalTools(project) : dots('project-menu', project)}</li>`;
}

/** Projects currently visible in the Brief (excluding those still folded under "N more"). */
export function visibleProjectsOf(state, now = Date.now()) {
  const projects = projectsOf(state, now);
  const isWhole = Boolean(state.work?.open?.includes('projects')) || projects.length <= MAX_PROJECTS + 1;
  return isWhole ? projects : projects.slice(0, MAX_PROJECTS);
}

/** @param {(head: { note: string }) => string} renderHead @param {{ excludeProjectIds?: Set<string> }} [options] */
export function renderProjects(state, renderHead, { excludeProjectIds } = {}) {
  const now = Date.now();
  const projects = projectsOf(state, now).filter((one) => !excludeProjectIds?.has(one.id));
  if (!projects.length) return '';
  const visible = visibleProjectsOf(state, now).filter((one) => !excludeProjectIds?.has(one.id));
  const isWhole = visible.length === projects.length;
  const waiting = projects.filter(({ state: at, needs }) => at !== 'proposed' && (needs || at === 'waiting')).length;
  return `
    <section class="brief-part" aria-labelledby="part-projects">
      ${renderHead({ note: waiting ? `${waiting} ${waiting === 1 ? 'waits' : 'wait'} for you` : '' })}
      <ul class="day-rows work-list">${visible.map((one) => renderProject(state, one, now)).join('')}</ul>
      ${isWhole ? '' : `<button type="button" class="more" data-action="fold-work" data-id="projects">${projects.length - MAX_PROJECTS} more</button>`}
    </section>`;
}

/** In the side panel, beside every other place. */
export function renderTasksWidget(state) {
  if (state.section === 'today' || !hasTasks(state)) return '';
  const open = groupsOf(state).today.filter(({ state: at }) => at !== 'done');
  if (!open.length) return '';
  return `<div class="box work-widget"><ul class="work-list">${open.slice(0, 5).map((task) => `
    <li class="work-row" data-key="widget-${escapeHtml(task.id)}"><button type="button" role="checkbox" class="work-tick is-${task.state}" id="widget-tick-${escapeHtml(task.id)}" data-action="tick-task" data-id="${escapeHtml(task.id)}" aria-checked="false" aria-label="${escapeHtml(task.title)}"><i></i></button><span class="work-text">${escapeHtml(task.title)}</span></li>`).join('')}</ul>
    ${open.length > 5 ? `<button type="button" class="link" data-action="nav" data-section="today">${open.length - 5} more</button>` : ''}</div>`;
}

/** The Markdown list: read from a file, with the sections that keep their words, and the agent that changes it. */
function renderList({ server: { work: { list }, agents } }) {
  if (!list) {
    return `<form id="work-file" class="work-add"><input type="text" id="work-file-path" name="path" maxlength="1000" autocomplete="off" spellcheck="false" placeholder="~/Documents/tasks.md" aria-label="A Markdown list that you already keep" /><button type="submit" class="btn">Read this list</button></form>
      <p class="setting-note">Do you already keep a Markdown list? Counterphase reads it and never changes it. It shows the tasks with today: or week: and a date.</p>`;
  }
  const approved = (agents?.list || []).filter(({ state }) => state === 'approved');
  return `
    <p class="setting-note ${list.problem ? 'is-problem' : ''}">${escapeHtml(list.problem ? `${list.problem} What you see can be old.` : `Read from ${list.path}. Counterphase never changes it.`)}</p>
    <div class="check-row"><label for="work-list-agent">Who makes your changes in it</label><select id="work-list-agent" data-action="work-list-agent"><option value="">Nobody yet</option>${approved.map(({ id, name }) => `<option value="${escapeHtml(id)}" ${id === list.agent ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('')}</select></div>
    ${list.sections.length ? `<p class="setting-note">Sections that only say “Private task”, also to agents:</p><div class="check-row">${list.sections.map(({ name, isClosed }, at) => `<label><input type="checkbox" id="work-close-${at}" data-action="close-section" data-name="${escapeHtml(name)}" ${isClosed ? 'checked' : ''} /> ${escapeHtml(name)}</label>`).join('')}</div>` : ''}
    ${list.unclear ? `<p class="setting-note">${list.unclear === 1 ? 'One task is' : `${list.unclear} tasks are`} private too, because a heading above was not clear. Write it like “## Garden”.</p>` : ''}
    <button type="button" class="btn" data-action="stop-list">Stop reading this list</button>`;
}

export const WORK_SCOPE_OPTIONS = Object.freeze([
  { value: 'new_chats', label: 'In new chats' },
  { value: 'when_asked', label: 'Only when I ask' },
  { value: 'off', label: 'Turn off' },
]);

/** In Settings: how it begins, agent update scope, chosen project folders, and who may read it. */
export function renderWorkSettings(state) {
  const { isUsed, isShared, isOn, scope: rawScope } = state.server.work;
  const scope = isOn ? (rawScope || 'new_chats') : 'off';
  const folders = state.server?.progress?.folders || [];
  return `
    ${isUsed ? '' : `<p class="setting-note">To begin, choose when your agent updates tasks and projects below, and approve it under Connected agents. Or add the first task here.</p>${renderAdd(state)}`}
    <div class="check-row">
      <label for="work-scope">Agent updates</label>
      <select id="work-scope" data-action="work-scope">
        ${WORK_SCOPE_OPTIONS.map(({ value, label }) => `<option value="${value}" ${scope === value ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}
      </select>
    </div>
    <div class="check-row"><label><input type="checkbox" id="work-shared" data-action="share-work" ${isShared ? 'checked' : ''} /> Share all tasks and projects with every approved agent</label></div>
    ${state.server?.progress ? `
    <div class="work-folders">
      <p class="setting-note">Project folders</p>
      ${folders.length
        ? `<ul class="choice-list">${folders.map(({ id, folder }) => `<li data-key="work-folder-${escapeHtml(id)}"><b>${escapeHtml(folder)}</b><button type="button" class="btn" data-action="progress-remove" data-id="${escapeHtml(id)}">Remove</button></li>`).join('')}</ul>`
        : '<p class="setting-note">No project folders chosen yet.</p>'}
      <button type="button" class="btn" data-action="open-project-chooser">Choose project folders</button>
    </div>` : ''}
    <div class="work-source">${renderList(state)}</div>`;
}
export const countTasks = (state) => tasksOf(state).filter(({ state: at }) => !['done', 'proposed'].includes(at)).length;
