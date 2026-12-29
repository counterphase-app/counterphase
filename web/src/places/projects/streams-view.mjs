/**
 * Projects page (slice 4 page) — Run 3 stream render helpers.
 *
 * Renders the expanded project body: each stream's checks, outputs, blockers
 * and source links. Quiet streams render greyed but visible; Previous streams
 * hide behind a "Previous (N)" disclosure that shows each hidden stream's
 * reason; Keep active is a per-stream person-only toggle.
 *
 * All user/data text is escaped with `escapeHtml`. The only unescaped text is
 * fixed markup and placeholder copy. These helpers perform no I/O, no model
 * call and no network fetch.
 */
import { escapeHtml } from '../../shared/html.js';
import { classifyStream } from './state.mjs';

/** Placeholders for wording Comms will replace. See PLACEHOLDERS-FOR-COMMS.md. */
export const STREAMS_COPY = Object.freeze({
  quiet: 'Quiet',
  previous: 'Previous',
  keepActive: 'Keep active',
  checks: 'Checks',
  outputs: 'Outputs',
  sourceLinks: 'Sources',
  noRecentUpdate: 'No recent update',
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

function streamName(stream) {
  return hasText(stream?.id) ? stream.id : '';
}

function classificationReasonText(classification) {
  if (!isObjectLike(classification)) return '';
  if (classification.reason === 'no-activity') return STREAMS_COPY.noRecentUpdate;
  return hasText(classification.reason) ? classification.reason : '';
}

/** A stream has renderable content only when one of its fields has text. */
function streamHasContent(stream) {
  if (!isObjectLike(stream)) return false;
  return (
    asArray(stream.checks).some((check) => isObjectLike(check) && hasText(check.title)) ||
    asArray(stream.outputs).some((output) => isObjectLike(output) && hasText(output.label)) ||
    asArray(stream.blockers).some((blocker) => isObjectLike(blocker) && hasText(blocker.text)) ||
    asArray(stream.sourceLinks).some((link) => hasText(link))
  );
}

/** Streams belonging to `project`, in read-model order. */
function streamsForProject(project, readModel) {
  const all = asArray(readModel?.streams).filter((stream) => isObjectLike(stream) && hasText(stream.id));
  const byId = new Map(all.map((stream) => [stream.id, stream]));
  const streamIds = asArray(project?.streamIds).filter((id) => hasText(id));

  if (streamIds.length > 0) {
    const out = [];
    const seen = new Set();
    for (const id of streamIds) {
      const stream = byId.get(id);
      if (stream) {
        out.push(stream);
        seen.add(id);
      }
    }
    for (const stream of all) {
      if (stream.projectId === project?.id && !seen.has(stream.id)) out.push(stream);
    }
    return out;
  }

  return all.filter((stream) => stream.projectId === project?.id);
}

function renderChecks(stream) {
  const checks = asArray(stream.checks).filter((check) => isObjectLike(check) && hasText(check.title));
  if (!checks.length) return '';
  const rows = checks.map((check) => {
    const state = hasText(check.state) ? ` <span class="pr-tag">${escapeHtml(check.state)}</span>` : '';
    const blocker = hasText(check.blocker) ? ` <span class="pr-step-detail">${escapeHtml(check.blocker)}</span>` : '';
    return `<li class="pr-step pr-stream-check"><span class="pr-step-title">${escapeHtml(check.title)}</span>${state}${blocker}</li>`;
  }).join('');
  return `<p class="pr-meta pr-stream-fields"><span class="pr-goal-label">${escapeHtml(STREAMS_COPY.checks)}</span></p><ol class="pr-steps pr-stream-checks">${rows}</ol>`;
}

function renderOutputs(stream) {
  const outputs = asArray(stream.outputs).filter((output) => isObjectLike(output) && hasText(output.label));
  if (!outputs.length) return '';
  const rows = outputs.map((output) => (
    `<li class="pr-step pr-stream-output"><span class="pr-step-title">${escapeHtml(output.label)}</span></li>`
  )).join('');
  return `<p class="pr-meta pr-stream-fields"><span class="pr-goal-label">${escapeHtml(STREAMS_COPY.outputs)}</span></p><ol class="pr-steps pr-stream-outputs">${rows}</ol>`;
}

function renderBlockers(stream) {
  const blockers = asArray(stream.blockers).filter((blocker) => isObjectLike(blocker) && hasText(blocker.text));
  if (!blockers.length) return '';
  const rows = blockers.map((blocker) => (
    `<li class="pr-step pr-stream-blocker"><span class="pr-step-detail">${escapeHtml(blocker.text)}</span></li>`
  )).join('');
  return `<ol class="pr-steps pr-stream-blockers">${rows}</ol>`;
}

function renderSourceLinks(stream) {
  const links = asArray(stream.sourceLinks).filter((link) => hasText(link));
  if (!links.length) return '';
  const tags = links.map((link) => `<span class="pr-tag">${escapeHtml(link)}</span>`).join('');
  return `<p class="pr-meta pr-stream-fields"><span class="pr-goal-label">${escapeHtml(STREAMS_COPY.sourceLinks)}</span>${tags}</p>`;
}

function renderStreamMeta(classification) {
  if (!isObjectLike(classification)) return '';
  const parts = [];
  if (classification.state === 'quiet') {
    parts.push(`<span class="pr-tag pr-stream-quiet-tag">${escapeHtml(STREAMS_COPY.quiet)}</span>`);
    const reason = classificationReasonText(classification);
    if (reason) parts.push(`<span>${escapeHtml(reason)}</span>`);
  } else if (classification.state === 'previous' || classification.state === 'unknown') {
    parts.push(`<span class="pr-tag pr-stream-previous-tag">${escapeHtml(STREAMS_COPY.previous)}</span>`);
    const reason = classificationReasonText(classification);
    if (reason) parts.push(`<span>${escapeHtml(reason)}</span>`);
  }
  return parts.length ? `<p class="pr-meta">${parts.join('')}</p>` : '';
}

/**
 * Renders one stream row with its person-only Keep active toggle.
 *
 * @param {object} stream stream read-model entry
 * @param {{ state: string, reason: string }} classification
 * @param {{ keepActive?: boolean }} [options]
 * @returns {string}
 */
export function renderStreamRow(stream, classification, options = {}) {
  if (!isObjectLike(stream)) return '';
  const name = streamName(stream);
  if (!name || !streamHasContent(stream)) return '';

  const cls = isObjectLike(classification) ? classification : { state: 'unknown', reason: 'no-activity' };
  const quiet = cls.state === 'quiet';
  const previous = cls.state === 'previous' || cls.state === 'unknown';
  const keepActive = options.keepActive === true || cls.reason === 'kept-active';

  const fields = [
    renderChecks(stream),
    renderOutputs(stream),
    renderBlockers(stream),
    renderSourceLinks(stream),
  ].filter(Boolean);
  const meta = renderStreamMeta(cls);

  return `
    <article class="pr-card pr-stream-row${quiet ? ' pr-stream-quiet' : ''}${previous ? ' pr-stream-previous' : ''}" data-stream-id="${escapeHtml(stream.id)}">
      <div class="pr-project-row">
        <div class="pr-project-left">
          <div class="pr-project-titles">
            <h4 class="pr-stream-name">${escapeHtml(name)}</h4>
            ${meta}
          </div>
        </div>
        <div class="pr-project-right">
          <button type="button" class="pr-link-btn pr-stream-keep${keepActive ? ' is-active' : ''}" data-action="projects-keep-active-toggle" data-id="${escapeHtml(stream.id)}" aria-pressed="${keepActive}">${escapeHtml(STREAMS_COPY.keepActive)}</button>
        </div>
      </div>
      ${fields.length ? `<div class="pr-project-body">${fields.join('')}</div>` : ''}
    </article>`;
}

function renderPreviousDisclosure(entries, projectId, state, options) {
  const showPrevious = isObjectLike(state) && state.showPreviousByProjectId?.[projectId] === true;
  const count = entries.length;
  const label = `${escapeHtml(STREAMS_COPY.previous)} (${count})`;
  const action = showPrevious ? 'projects-previous-hide' : 'projects-previous-show';
  const toggle = `<button type="button" class="pr-more-btn" data-action="${action}" data-id="${escapeHtml(projectId ?? '')}" aria-expanded="${showPrevious}">${label}</button>`;

  if (showPrevious) {
    const rows = entries.map(({ stream, classification }) =>
      renderStreamRow(stream, classification, { ...options, keepActive: false }),
    ).filter(Boolean).join('');
    return `
    <div class="pr-streams-previous is-open" data-project-id="${escapeHtml(projectId ?? '')}">
      ${toggle}
      ${rows ? `<div class="pr-streams-previous-body">${rows}</div>` : ''}
    </div>`;
  }

  const reasons = entries.map(({ stream, classification }) => {
    const name = streamName(stream);
    const reason = classificationReasonText(classification);
    return `<li class="pr-streams-reason"><span class="pr-stream-name">${escapeHtml(name)}</span>${reason ? `<span class="pr-tag">${escapeHtml(reason)}</span>` : ''}</li>`;
  }).join('');

  return `
    <div class="pr-streams-previous" data-project-id="${escapeHtml(projectId ?? '')}">
      ${toggle}
      <ul class="pr-streams-previous-reasons">${reasons}</ul>
    </div>`;
}

/**
 * Renders the expanded project body: visible (active + quiet) stream rows plus
 * the Previous disclosure. Streams with nothing to show are omitted, and a
 * project with no renderable streams returns an empty string.
 *
 * @param {object} project project read-model entry
 * @param {object} readModel output of `normalizeProjectActivity`
 * @param {object} [state] output of `createProjectsPageState`
 * @param {{ nowIso?: string|number, keepActive?: boolean }} [options]
 * @returns {string}
 */
export function renderStreamsForProject(project, readModel, state, options = {}) {
  const projectId = isObjectLike(project) && hasText(project.id) ? project.id : null;
  const streams = streamsForProject(project, readModel);

  const entries = [];
  for (const stream of streams) {
    if (!streamHasContent(stream)) continue;
    const keepActive = isObjectLike(state) && state.keepActiveByStreamId?.[stream.id] === true;
    const classification = classifyStream(readModel, stream.id, options.nowIso, keepActive)
      || { state: 'unknown', reason: 'no-activity' };
    entries.push({ stream, classification });
  }
  if (!entries.length) return '';

  const current = entries.filter(({ classification }) =>
    classification.state === 'active' || classification.state === 'quiet',
  );
  const previous = entries.filter(({ classification }) =>
    classification.state === 'previous' || classification.state === 'unknown',
  );

  const parts = [];
  if (current.length) {
    parts.push(current.map(({ stream, classification }) =>
      renderStreamRow(stream, classification, {
        ...options,
        keepActive: isObjectLike(state) && state.keepActiveByStreamId?.[stream.id] === true,
      }),
    ).filter(Boolean).join(''));
  }
  if (previous.length) {
    parts.push(renderPreviousDisclosure(previous, projectId, state, options));
  }

  return parts.filter(Boolean).join('');
}
