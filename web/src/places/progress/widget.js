/** Side panel widget for Projects (agent progress). */
import { escapeHtml } from '../../shared/html.js';
import { ago, FINISHED_STATES, projectsInOrder } from './model.js';

export function renderProgressWidget(state) {
  const data = state.server?.progress;
  if (!data?.on || !Array.isArray(data.projects) || !data.projects.length || state.section === 'progress') return '';
  const now = Date.now();
  const top = projectsInOrder(data.projects, now).slice(0, 4);
  const rows = top.map((project) => {
    const ready = (project.steps || []).filter((s) => FINISHED_STATES.includes(s.state)).length;
    const total = (project.steps || []).length;
    const meta = project.needs?.length
      ? `<span class="pr-w-meta pr-w-need">${project.needs.length} for you</span>`
      : project.stale && project.updated
        ? `<span class="pr-w-meta pr-w-late">${escapeHtml(ago(project.updated, now))}</span>`
        : `<span class="pr-w-meta">${ready}/${total}</span>`;
    return `<button type="button" class="pr-w-row" data-action="progress-open" data-id="${escapeHtml(project.id)}"><span class="pr-w-title">${escapeHtml(project.title)}</span>${meta}</button>`;
  });
  return `<div class="box pr-widget">${rows.join('')}</div>`;
}
