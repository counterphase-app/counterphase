import { topicsOf } from './filters.js';
import { withMic } from '../../shared/dictation/mic.js';
import { escapeHtml, renderParagraphs } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { renderAvatar } from '../../shared/parts.js';
import { clock } from '../../shared/text.js';
import { inProgressItems, progressLabel, shareDone } from './inProgress.js';

/** Attribution line for links saved by an agent, e.g. "Added by Claude at 10:21". */
export function addedByLabel(item) {
  const by = typeof item?.extra?.addedBy === 'string' ? item.extra.addedBy.trim() : '';
  const at = item?.extra?.addedAt;
  if (!by && !Number.isFinite(at)) return '';
  const who = by || 'your agent';
  return Number.isFinite(at) ? `Added by ${who} at ${clock(at)}` : `Added by ${who}`;
}

export function renderAddedBy(item) {
  const label = addedByLabel(item);
  return label ? `<span class="saved-added-by">${escapeHtml(label)}</span>` : '';
}

export function renderSavedFilters(state) {
  if (state.section !== 'saved' || state.showsInProgress || state.showsHighlights || state.showsJournal) return '';
  const items = state.savedCandidates || [];
  if (!items.length) return '';
  const f = state.savedFilters || { type: 'all', length: 'all', source: 'all', readState: 'all', topic: 'all', sort: 'newest' };
  const sources = [...new Set(items.map((i) => i.sourceLabel).filter(Boolean))].sort();
  const topics = [...new Set(items.flatMap(topicsOf))].sort();
  const hasActive = f.type !== 'all' || f.length !== 'all' || f.source !== 'all' || f.readState !== 'all' || f.topic !== 'all' || f.sort !== 'newest';
  const sel = (facet, label, value, options) => `
    <label class="saved-facet ${value !== 'all' ? 'is-active' : ''}">
      <span class="saved-facet-k">${label}</span>
      <select data-action="saved-filter" data-facet="${facet}" aria-label="${label}">
        ${options.map(([v, text]) => `<option value="${escapeHtml(v)}" ${value === v ? 'selected' : ''}>${escapeHtml(text)}</option>`).join('')}
      </select>
    </label>`;
  return `
    <div class="saved-filters" role="group" aria-label="Filter saved items">
      ${sel('type', 'Type', f.type, [['all', 'All'], ['reading', 'Read'], ['video', 'Watch'], ['podcast', 'Listen'], ['mail', 'Mail']])}
      ${sel('length', 'Length', f.length, [['all', 'All'], ['short', '≤ 5 min'], ['medium', '5–15 min'], ['long', '15+ min']])}
      ${sources.length > 1 ? sel('source', 'Source', f.source, [['all', 'All'], ...sources.map((s) => [s, s])]) : ''}
      ${sel('readState', 'State', f.readState, [['all', 'All'], ['unread', 'New'], ['read', 'Done']])}
      ${topics.length ? sel('topic', 'Topic', f.topic, [['all', 'All'], ...topics.map((t) => [t, t])]) : ''}
      <button type="button" class="saved-sort-btn" data-action="saved-sort" aria-pressed="${f.sort === 'oldest'}">${f.sort === 'oldest' ? 'Oldest first' : 'Newest first'}</button>
      ${hasActive ? '<button type="button" class="text-btn saved-clear-btn" data-action="saved-clear-filters">Clear</button>' : ''}
    </div>`;
}

export function renderSavedProgress(item) {
  let pct = 0;
  if (Number.isFinite(item?.readProgress) && item.readProgress > 0) {
    pct = item.readProgress <= 1 ? Math.round(item.readProgress * 100) : Math.round(item.readProgress);
  } else if (Number.isFinite(item?.positionSec) && Number.isFinite(item?.durationSec) && item.durationSec > 0 && item.positionSec > 0) {
    pct = Math.round((item.positionSec / item.durationSec) * 100);
  }
  if (pct <= 0 || pct >= 100) return '';
  const verb = item?.kind === 'video' ? ' watched' : item?.kind === 'podcast' ? ' played' : item?.kind === 'reading' ? ' read' : '';
  const label = `${pct}%${verb}`;
  return `<span class="saved-progress"><progress class="saved-progress-bar" max="100" value="${pct}" aria-label="${label}"></progress><span class="saved-progress-label">${label}</span></span>`;
}

/** Started, unfinished podcasts, videos and articles, newest first. */
export function renderInProgressList(state) {
  const items = state.query?.trim() ? state.visibleItems || [] : inProgressItems(state.items);
  if (!items.length) {
    return '<div class="empty-state in-progress-empty"><p>Podcasts, videos and articles you start appear here.</p></div>';
  }
  return `<div class="item-list in-progress-list" role="list">${items.map((item) => renderInProgressRow(state, item)).join('')}</div>`;
}

function renderInProgressRow(state, item) {
  const id = escapeHtml(item.id);
  const isPlayable = item.kind === 'podcast' || item.kind === 'video';
  const share = shareDone(item);
  const pct = share !== null ? Math.max(2, Math.min(99, Math.round(share * 100))) : 0;
  const label = progressLabel(item);
  const isSelected = state.selectedId === item.id;
  const actionLabel = isPlayable ? 'Resume' : 'Open';
  const actionName = isPlayable ? 'resume-item' : 'select-item';
  return `
    <article class="item-card in-progress-row ${isSelected ? 'is-selected' : ''}" role="listitem" data-id="${id}">
      <button type="button" class="in-progress-open" data-action="select-item" data-id="${id}">
        ${renderAvatar(state, item)}
        <span class="in-progress-copy">
          <span class="in-progress-source">${escapeHtml(item.sourceLabel || item.author || '')}</span>
          <strong class="in-progress-title">${escapeHtml(item.title)}</strong>
        </span>
      </button>
      <div class="in-progress-foot">
        <div class="in-progress-meter">
          ${share !== null ? `<progress class="in-progress-bar" max="100" value="${pct}" aria-hidden="true"></progress>` : ''}
          ${label ? `<span class="in-progress-label">${escapeHtml(label)}</span>` : ''}
        </div>
        <div class="in-progress-acts">
          <button type="button" class="btn in-progress-btn" data-action="${actionName}" data-id="${id}">${actionLabel}</button>
          <button type="button" class="icon-btn in-progress-more" data-action="open-menu" data-menu="in-progress-item" data-id="${id}" aria-haspopup="menu" aria-label="More actions for ${escapeHtml(item.title)}" title="More">${iconSvg('dots', 16)}</button>
        </div>
      </div>
    </article>`;
}

export function renderNoteComposer(state) {
  return `
    <form id="new-note-form" class="composer-card">
      <div class="composer-head">
        <span>New local note</span>
        <button id="note-composer-cancel" type="button" class="text-btn" data-action="toggle-composer">Cancel</button>
      </div>
      ${withMic(`<input id="note-composer-title" data-draft="new-note:title" name="title" type="text" placeholder="${state.isServerMode ? 'Title (optional)' : 'Note title'}" ${state.isServerMode ? '' : 'required'} autocomplete="off" />`)}
      ${withMic(`<textarea id="note-composer-body" data-draft="new-note:body" name="body" rows="3" aria-label="Note" aria-describedby="note-composer-storage" placeholder="Write a note"></textarea>`)}
      <p id="note-composer-storage" class="setting-note">Saved ${state.isServerMode ? 'on this computer' : 'locally in your browser'}.</p>
      <div class="composer-foot">
        <label class="checkbox-label">
          <input id="note-composer-pin" data-draft="new-note:pin" name="pin" type="checkbox" />
          <span>Pin to Brief</span>
        </label>
        <button id="note-composer-save" type="submit" class="primary-pill">Save note</button>
      </div>
    </form>
  `;
}

export function renderReadOnlyNoteDetail(state, item) {
  return `
    <section class="detail-body">
      <div class="prose">
        ${renderParagraphs(item.body)}
      </div>
      <div class="demo-notice">
        ${
          state.isLiveMode
            ? 'Live Brief context from your Mac · Read-only in browser memory.'
            : 'Imported Brief context · Read-only in browser memory. Return to demo to edit local scratchpad notes.'
        }
      </div>
    </section>
  `;
}

export function renderNoteEditorDetail(state, item) {
  return `
    <section class="note-editor-section" data-key="edit-${escapeHtml(item.id)}" aria-label="Edit local note">
      <label class="field-label" for="note-edit-title">Title</label>
      ${withMic(`<textarea id="note-edit-title" data-draft="note:${escapeHtml(item.id)}:title" class="note-input" rows="1">${escapeHtml(item.title)}</textarea>`)}
      <label class="field-label" for="note-edit-body">Body</label>
      ${withMic(`<textarea id="note-edit-body" data-draft="note:${escapeHtml(item.id)}:body" class="note-textarea" rows="9">${escapeHtml(item.body)}</textarea>`)}
      <div class="note-editor-foot">
        <span class="muted-small">${state.isServerMode ? 'Saved on this computer.' : 'Saved in this browser.'}</span>
        ${state.isServerMode ? `<button id="note-edit-delete" type="button" class="pill-btn" data-action="delete-note" data-id="${escapeHtml(item.id)}">${iconSvg('trash', 14)}<span>Delete</span></button>` : ''}
        <button id="note-edit-save" type="button" class="primary-pill" data-action="save-note-edit" data-id="${escapeHtml(item.id)}">Save changes</button>
      </div>
    </section>
  `;
}
