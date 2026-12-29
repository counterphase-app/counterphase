/**
 * Projects page (slice 4 page) renderer.
 *
 * Composes the pure summary helpers into the page: decisions first, blockers
 * second, active projects third and the "Not started" group last. This module
 * performs no I/O, no model call and no network fetch.
 */
import { splitAttention } from './model.mjs';
import {
  hasProjectStatus,
  renderActiveProjectsList,
  renderAttentionSection,
  renderNotStartedGroup,
} from './summary-view.mjs';

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * @param {object} readModel output of `normalizeProjectActivity`
 * @param {{ nowIso?: string, agentOrder?: string[] | null, state?: object | null }} [options]
 * @returns {string}
 */
export function renderProjectsPage(readModel = {}, options = {}) {
  const model = isObjectLike(readModel) ? readModel : {};
  const nowIso = options.nowIso ?? new Date().toISOString();
  const projects = asArray(model.projects);
  const active = projects.filter((project) => hasProjectStatus(project));
  const notStarted = projects.filter((project) => !hasProjectStatus(project));

  const sections = [
    renderAttentionSection(splitAttention(model), nowIso),
    renderActiveProjectsList(active, { nowIso, agentOrder: options.agentOrder ?? null, state: options.state ?? null }),
    renderNotStartedGroup(notStarted, { nowIso, agentOrder: options.agentOrder ?? null, state: options.state ?? null }),
  ].filter(Boolean);

  return sections.length ? `<div class="pr-page">${sections.join('')}</div>` : '';
}
