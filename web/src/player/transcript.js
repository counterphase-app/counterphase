import { escapeHtml, formatTime } from '../shared/html.js';
import { withMic } from '../shared/dictation/mic.js';
import { renderMadeHere } from './transcribe.js';

export function hasDeclaredTranscript(state, item) {
  if (!item || item.private || state.isReadOnly) return false;
  if (Array.isArray(item.transcript) && item.transcript.length > 0) return true;
  return Boolean(state.isServerMode && ['podcast', 'video'].includes(item.kind) && item.transcriptRevision);
}

function renderLoad(state, item, request, designed = false) {
  const id = escapeHtml(item.id);
  const loading = request?.state === 'loading';
  const failed = request?.state === 'unavailable';
  return `
    <section class="transcript-section" aria-label="Transcript">
      <div class="transcript-head"><h3>${designed ? 'From the transcript' : 'Transcript'}</h3></div>
      ${item.transcriptMadeAt
    ? `<div id="transcript-disclosure">${renderMadeHere(state, item)}</div>`
    : '<p class="muted-small" id="transcript-disclosure">Load the transcript from the podcast publisher.</p>'}
      <button type="button" class="pill-btn" data-action="pod-load-transcript" data-id="${id}" aria-describedby="transcript-disclosure" ${loading ? 'disabled' : ''}>${failed ? 'Try again' : item.transcriptMadeAt ? 'Show transcript' : 'Load transcript'}</button>
      <p class="muted-small" role="status">${loading ? 'Loading transcript…' : failed ? 'Couldn’t load the transcript.' : ''}</p>
    </section>`;
}

const requestOf = (state, item) => {
  const saved = state.podcast?.publisherTranscript;
  const canLoad = state.isServerMode && !state.isReadOnly && !item.private && item.transcriptRevision;
  return { canLoad, request: canLoad && saved?.id === item.id && saved.revision === item.transcriptRevision ? saved : null };
};

/** The lines of the transcript that are here now, in order. None are fetched. */
export function cuesOf(state, item) {
  const supplied = Array.isArray(item.transcript) ? item.transcript : [];
  return (requestOf(state, item).request?.cues || supplied)
    .filter((cue) => typeof cue?.text === 'string' && cue.text.trim()
      && (cue.timeSec === undefined || (Number.isFinite(cue.timeSec) && cue.timeSec >= 0)))
    .sort((a, b) => (a.timeSec ?? Infinity) - (b.timeSec ?? Infinity));
}

export function renderTranscript(state, item, { designed = false } = {}) {
  const { canLoad, request } = requestOf(state, item);
  const cues = cuesOf(state, item);
  if (!cues.length) return canLoad ? renderLoad(state, item, request, designed) : '';

  const query = (state.transcriptQuery || '').trim().toLowerCase();
  const position = item.positionSec || 0;
  const id = escapeHtml(item.id);
  const rows = cues.map(({ timeSec, endSec, text, speaker }, index) => {
    const end = Math.min(endSec ?? Infinity, cues[index + 1]?.timeSec ?? Infinity);
    if (query && !`${speaker || ''} ${text}`.toLowerCase().includes(query)) return '';
    const content = `<span class="cue-text">${speaker ? `<strong>${escapeHtml(speaker)}</strong> ` : ''}${escapeHtml(text)}</span>`;
    if (timeSec === undefined) return `<li class="transcript-paragraph">${content}</li>`;
    const current = position >= timeSec && position < end;
    return `
      <li><button type="button" class="cue-row${designed ? ' tl' : ''}${current ? ' is-current' : ''}" ${current ? 'aria-current="true"' : ''} data-action="pod-seek" data-id="${id}" data-sec="${timeSec}" data-end="${end}">
        <span class="cue-time">${formatTime(timeSec)}</span>
        ${content}
      </button></li>`;
  }).join('');

  return `
    <section class="transcript-section" aria-label="Transcript">
      <div class="transcript-head">
        <h3>${designed ? 'From the transcript' : 'Transcript'}</h3>
        ${withMic(`<input type="search" id="transcript-search-input" aria-label="Search transcript" placeholder="Filter transcript…" value="${escapeHtml(state.transcriptQuery || '')}">`, { ai: false })}
      </div>
      ${renderMadeHere(state, item)}
      <ul class="transcript-list" data-transcript-id="${id}" role="list">${rows}</ul>
      ${rows ? '' : '<p class="muted-small" role="status">No matching lines.</p>'}
    </section>`;
}

const paintedCue = new WeakMap();

export function paintCurrentCue(root, id, positionSec) {
  const panelOpen = root?.dataset?.panel === 'open';
  for (const list of root.querySelectorAll('[data-transcript-id]')) {
    if (list.dataset.transcriptId !== id) continue;
    if (!panelOpen && list.closest('[data-part="panel"]')) continue;
    const rows = [...list.querySelectorAll('.cue-row')];
    const index = rows.findLastIndex(
      (row) => positionSec >= Number(row.dataset.sec) && positionSec < Number(row.dataset.end),
    );
    const prev = paintedCue.get(list);
    if (prev?.id === id && prev?.index === index) continue;
    paintedCue.set(list, { id, index });
    const current = index >= 0 ? rows[index] : null;
    const previous = list.querySelector('.is-current');
    if (previous === current) continue;
    previous?.classList.remove('is-current');
    previous?.removeAttribute('aria-current');
    current?.classList.add('is-current');
    current?.setAttribute('aria-current', 'true');
  }
}
