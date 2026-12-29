/**
 * Projects page (slice 4 page) — Run 4 archive search and restore renderer.
 *
 * Renders the searchable archived-project section and its person-only restore
 * confirmation. All user/data text is escaped with `escapeHtml`; the only
 * unescaped text is fixed copy constants and markup. These helpers perform no
 * I/O, no model call and no network fetch.
 */
import { escapeHtml } from '../../shared/html.js';
import { withMic } from '../../shared/dictation/mic.js';
import { archivedProjects, searchArchived } from './archive.mjs';

/** Placeholders for wording Comms will replace. See PLACEHOLDERS-FOR-COMMS.md. */
export const ARCHIVE_COPY = Object.freeze({
  archive: 'Archive',
  search: 'Search archive',
  restore: 'Restore',
  confirmRestore: 'Restore this project?',
  undo: 'Undo',
});

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function projectName(project) {
  return hasText(project?.name) ? project.name : (hasText(project?.id) ? project.id : '');
}

function projectGoalText(project) {
  const parts = asArray(project?.goals)
    .map((goal) => (isObjectLike(goal) && hasText(goal.text) ? goal.text.trim() : ''))
    .filter(Boolean);
  if (hasText(project?.goal)) parts.push(project.goal.trim());
  return parts.join(' · ');
}

function readOption(options, key, fallback) {
  return options[key] !== undefined ? options[key] : fallback;
}

/**
 * Renders one archive row with a person-only Restore control. When
 * `pendingRestoreId` matches this project, the row also renders the confirm
 * bar with Undo. No network or model call happens here.
 *
 * @param {object} project archived project read-model entry
 * @param {{ nowIso?: string, archiveQuery?: string, pendingRestoreId?: string | null, state?: object | null }} [options]
 * @returns {string}
 */
export function renderArchiveRow(project, options = {}) {
  if (!isObjectLike(project)) return '';
  const opts = isObjectLike(options) ? options : {};
  const id = hasText(project.id) ? project.id : '';
  if (!id) return '';
  const name = projectName(project);
  if (!name) return '';

  const state = isObjectLike(opts.state) ? opts.state : null;
  const pendingRestoreId = readOption(opts, 'pendingRestoreId', state?.pendingRestoreId ?? null);
  const confirm = pendingRestoreId === id;

  const goal = projectGoalText(project);
  const restore = `<button type="button" class="btn pr-archive-restore" data-action="projects-archive-restore" data-id="${escapeHtml(id)}">${escapeHtml(ARCHIVE_COPY.restore)}</button>`;

  const confirmBar = confirm
    ? `
    <div class="pr-confirm-bar" data-action="projects-archive-restore" data-confirm data-id="${escapeHtml(id)}" role="alertdialog">
      <p class="pr-confirm-text">${escapeHtml(ARCHIVE_COPY.confirmRestore)} <strong>${escapeHtml(name)}</strong></p>
      <div class="pr-confirm-actions">
        <button type="button" class="btn is-first" data-action="projects-archive-restore" data-id="${escapeHtml(id)}" data-confirm="1">${escapeHtml(ARCHIVE_COPY.restore)}</button>
        <button type="button" class="pr-link-btn" data-action="projects-archive-cancel" data-id="${escapeHtml(id)}">${escapeHtml(ARCHIVE_COPY.undo)}</button>
      </div>
    </div>`
    : '';

  return `
    <article class="pr-card pr-archive-row" data-project-id="${escapeHtml(id)}">
      <div class="pr-project-row">
        <div class="pr-project-left">
          <div class="pr-project-titles">
            <h3>${escapeHtml(name)}</h3>
            ${goal ? `<p class="pr-project-sub">${escapeHtml(goal)}</p>` : ''}
          </div>
        </div>
        <div class="pr-project-right">
          ${restore}
        </div>
      </div>
      ${confirmBar}
    </article>`;
}

/**
 * Renders the searchable archive section. Returns `''` when the read model has
 * no archived projects; a query with no matches still renders the search box
 * but no rows.
 *
 * @param {object} readModel output of `normalizeProjectActivity`
 * @param {{ nowIso?: string, archiveQuery?: string, pendingRestoreId?: string | null, state?: object | null }} [options]
 * @returns {string}
 */
export function renderArchiveSection(readModel = {}, options = {}) {
  const projects = archivedProjects(readModel);
  if (!projects.length) return '';

  const opts = isObjectLike(options) ? options : {};
  const state = isObjectLike(opts.state) ? opts.state : null;
  const archiveQuery = readOption(opts, 'archiveQuery', state?.archiveQuery ?? '');
  const pendingRestoreId = readOption(opts, 'pendingRestoreId', state?.pendingRestoreId ?? null);
  const matches = searchArchived(readModel, archiveQuery, opts.nowIso);

  const rows = matches
    .map((project) => renderArchiveRow(project, {
      nowIso: opts.nowIso,
      archiveQuery,
      pendingRestoreId,
      state,
    }))
    .filter(Boolean)
    .join('');

  const count = matches.length > 0 ? `<span class="pr-count">${matches.length}</span>` : '';

  return `
    <section class="pr-section pr-archive" aria-label="${escapeHtml(ARCHIVE_COPY.archive)}">
      <div class="pr-sec-head">
        <h2>${escapeHtml(ARCHIVE_COPY.archive)}</h2>
        ${count}
      </div>
      <div class="pr-archive-search">
        <label class="pr-search-label" for="pr-archive-search-input">${escapeHtml(ARCHIVE_COPY.search)}</label>
        ${withMic(`<input type="search" id="pr-archive-search-input" name="q" class="field" value="${escapeHtml(archiveQuery)}" data-action="projects-archive-search" data-draft="projects-archive-query" autocomplete="off" aria-label="${escapeHtml(ARCHIVE_COPY.search)}" />`, { ai: false })}
      </div>
      ${rows ? `<div class="pr-rows">${rows}</div>` : ''}
    </section>`;
}
