/** Shared renderer for "Done when" + "Latest update" on projects and agent tasks. All text is escaped. */
import { escapeHtml } from './html.js';
import { withMic } from './dictation/mic.js';
import { clock } from './text.js';
import {
  DONE_LOOKS_LIKE_EDIT_LABEL,
  DONE_LOOKS_LIKE_LABEL,
  DONE_LOOKS_LIKE_MAX_CHARS,
  DONE_LOOKS_LIKE_PLACEHOLDER,
  formatDoneLooksLikeChange,
  GOAL_NOTE_MAX_CHARS,
  LATEST_UPDATE_LABEL,
  NOT_THE_GOAL_LABEL,
  NOT_THE_GOAL_TITLE,
} from './doneLooksLike.js';

/**
 * @param {{
 *   id: string,
 *   prefix: 'work' | 'progress',
 *   doneLooksLike?: string,
 *   doneLooksLikeChange?: { by?: 'agent' | 'person', agent?: string, previous?: string, at: number } | null,
 *   latestUpdate?: string,
 *   latestUpdateAt?: number | null,
 *   goalFlag?: { at: number, note?: string } | null,
 *   canFlag?: boolean,
 *   readOnly?: boolean,
 *   editor?: { id: string, mode: 'edit' | 'flag', busy?: boolean, error?: string } | null,
 *   compact?: boolean,
 * }} options
 */
export function renderDoneLooksLike({
  id,
  prefix,
  doneLooksLike = '',
  doneLooksLikeChange = null,
  latestUpdate = '',
  latestUpdateAt = null,
  goalFlag = null,
  canFlag = true,
  readOnly = false,
  editor = null,
  compact = false,
}) {
  const isEditing = !readOnly && editor?.id === id && editor?.mode === 'edit';
  const isFlagging = !readOnly && editor?.id === id && editor?.mode === 'flag';
  const busy = Boolean(editor?.busy);
  const error = editor?.id === id ? (editor.error || '') : '';
  const hasText = Boolean(doneLooksLike);
  const hasUpdate = Boolean(latestUpdate);
  const showGoal = hasText || isEditing || isFlagging || Boolean(goalFlag);
  if (!showGoal && !hasUpdate) return '';

  const safeId = escapeHtml(id);
  const domId = `${prefix}-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  const changeLine = hasText && doneLooksLikeChange && Number.isFinite(doneLooksLikeChange.at)
    ? `<p class="dll-change">${escapeHtml(formatDoneLooksLikeChange({
      by: doneLooksLikeChange.by,
      agent: doneLooksLikeChange.agent,
      time: clock(doneLooksLikeChange.at),
      previous: doneLooksLikeChange.previous,
    }))}</p>`
    : '';

  const flagLine = goalFlag
    ? `<p class="dll-flagged" role="status">${escapeHtml(goalFlag.note ? `${NOT_THE_GOAL_LABEL} · ${goalFlag.note}` : NOT_THE_GOAL_LABEL)}</p>`
    : '';

  const actions = !readOnly && !isEditing && !isFlagging && hasText
    ? `<span class="dll-actions">
        <button type="button" class="dll-btn" data-action="${prefix}-dll-edit" data-id="${safeId}">${escapeHtml(DONE_LOOKS_LIKE_EDIT_LABEL)}</button>
        ${canFlag ? `<button type="button" class="dll-btn is-flag" data-action="${prefix}-dll-flag" data-id="${safeId}" aria-label="${escapeHtml(NOT_THE_GOAL_TITLE)}" title="${escapeHtml(NOT_THE_GOAL_TITLE)}">${escapeHtml(NOT_THE_GOAL_LABEL)}</button>` : ''}
      </span>`
    : '';

  let goalCol = '';
  if (showGoal) {
    if (isEditing) {
      goalCol = `<div class="dll-goal">
        <div class="dll-head">
          <span class="dll-label">${escapeHtml(DONE_LOOKS_LIKE_LABEL)}</span>
        </div>
        <form class="dll-form" data-form="${prefix}-dll-edit-form" data-id="${safeId}" data-closed>
          <label class="sr-only" for="dll-edit-${escapeHtml(domId)}">${escapeHtml(DONE_LOOKS_LIKE_LABEL)}</label>
          ${withMic(`<textarea id="dll-edit-${escapeHtml(domId)}" class="dll-input" name="doneLooksLike" rows="3" maxlength="${DONE_LOOKS_LIKE_MAX_CHARS}" placeholder="${escapeHtml(DONE_LOOKS_LIKE_PLACEHOLDER)}" ${busy ? 'disabled' : ''}>${escapeHtml(doneLooksLike)}</textarea>`, { ai: false })}
          ${error ? `<p class="dll-error" role="alert">${escapeHtml(error)}</p>` : ''}
          <div class="dll-form-acts">
            <button type="submit" class="btn is-first dll-submit" ${busy ? 'disabled' : ''}>Save</button>
            <button type="button" class="btn dll-cancel" data-action="${prefix}-dll-cancel" data-id="${safeId}">Cancel</button>
          </div>
        </form>
      </div>`;
    } else {
      const heading = hasText
        ? `<p class="dll-text"><span class="dll-label">${escapeHtml(DONE_LOOKS_LIKE_LABEL)}</span> ${escapeHtml(doneLooksLike).replace(/\n/g, '<br>')}</p>`
        : `<span class="dll-label">${escapeHtml(DONE_LOOKS_LIKE_LABEL)}</span>`;
      const flagForm = isFlagging
        ? `<form class="dll-form" data-form="${prefix}-dll-flag-form" data-id="${safeId}" data-closed>
            <label class="sr-only" for="dll-flag-${escapeHtml(domId)}">Note for your agent (optional)</label>
            ${withMic(`<input id="dll-flag-${escapeHtml(domId)}" class="dll-note-input" type="text" name="note" maxlength="${GOAL_NOTE_MAX_CHARS}" autocomplete="off" placeholder="Optional note for your agent" ${busy ? 'disabled' : ''} />`, { ai: false })}
            ${error ? `<p class="dll-error" role="alert">${escapeHtml(error)}</p>` : ''}
            <div class="dll-form-acts">
              <button type="submit" class="btn is-first dll-submit" ${busy ? 'disabled' : ''}>Send</button>
              <button type="button" class="btn dll-cancel" data-action="${prefix}-dll-cancel" data-id="${safeId}">Cancel</button>
            </div>
          </form>`
        : '';
      goalCol = `<div class="dll-goal">
        <div class="dll-head">
          ${heading}
          ${actions}
        </div>
        ${changeLine}${flagLine}${flagForm}
      </div>`;
    }
  }

  const updateCol = hasUpdate
    ? `<div class="dll-update">
        <div class="dll-head">
          <span class="dll-label">${escapeHtml(LATEST_UPDATE_LABEL)}</span>
          ${Number.isFinite(latestUpdateAt) ? `<span class="dll-time">${escapeHtml(clock(latestUpdateAt))}</span>` : ''}
        </div>
        <p class="dll-update-text">${escapeHtml(latestUpdate)}</p>
      </div>`
    : '';

  return `
    <div class="dll-panel${showGoal && hasUpdate ? ' has-update' : ''}${goalFlag ? ' is-flagged' : ''}${compact ? ' is-compact' : ''}">
      ${goalCol}
      ${updateCol}
    </div>`;
}
