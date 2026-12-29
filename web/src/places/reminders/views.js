/** The row menu, the small window it opens, and the line that adds a reminder. */
import { withMic } from '../../shared/dictation/mic.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { appOf, isOutside, overdueIds, recordOf } from './record.js';

export const renderRowMenu = (id, title, look = 'ib') =>
  `<button type="button" class="${look} rm-more" data-action="reminder-menu" data-id="${escapeHtml(id)}" aria-haspopup="menu" aria-label="Change ${escapeHtml(title)}" title="Change">${iconSvg('dots', 15)}</button>`;

/** Why the last change of this row did not happen. */
export const renderRowProblem = (state, id) => (state.reminderRows?.problems[id]
  ? `<span class="rm-problem" role="alert">${escapeHtml(state.reminderRows.problems[id])}</span>` : '');

export const renderAllToday = (state) => (!state.isReadOnly && overdueIds(state).length > 1
  ? '<button type="button" class="btn rm-all-today" data-action="reminders-all-today">Move all to today</button>' : '');

export const renderAddLine = () => `<form id="glance-reminder-form" class="rm-add">
${withMic(`<input id="glance-reminder" name="line" type="text" maxlength="300" autocomplete="off" aria-label="Add a reminder" placeholder="Add a reminder" data-draft="glance-reminder:line">`, { ai: false })}
</form>`;

/** What happens to the one in a connected app when it is deleted or changed. */
function consequence(record) {
  if (!isOutside(record.id)) return record.isRepeating ? 'It repeats, and every time of it goes. You can undo this for a few seconds.' : 'You can undo this for a few seconds.';
  return `It is deleted in ${appOf(record.id)} too${record.isRepeating ? ', with every time of it' : ''}. This cannot be undone.`;
}

const field = (label, html) => `<label class="task-add-field"><span>${label}</span>${html}</label>`;

export function renderReminderDialog(state) {
  const { dialog } = state.reminderRows || {};
  const record = dialog && recordOf(state, dialog.id);
  if (!record) return '';
  const heading = { when: 'Pick date and time', edit: 'Edit reminder', delete: 'Delete this reminder?' }[dialog.kind];
  const dates = `<div class="task-add-row">
    ${field('Date', `<input name="day" type="date" value="${escapeHtml(record.day || '')}">`)}
    ${field('Time (optional)', `<input name="time" type="time" value="${escapeHtml(record.time || '')}">`)}
  </div>`;
  const body = dialog.kind === 'delete' ? `<p><b>${escapeHtml(record.title)}</b></p><p class="setting-note">${escapeHtml(consequence(record))}</p>`
    : dialog.kind === 'when' ? `<p><b>${escapeHtml(record.title)}</b></p>${dates}`
      : `${field('Title', withMic(`<input id="rm-title" aria-label="Title" name="title" type="text" maxlength="200" required autocomplete="off" value="${escapeHtml(record.title)}">`, { ai: false }))}${dates}
        ${field('Note', withMic(`<textarea id="rm-note" aria-label="Note" name="note" rows="3" maxlength="2000">${escapeHtml(record.note)}</textarea>`, { ai: false }))}`;
  return `<div class="modal-backdrop task-add-backdrop" data-action="close-reminder-dialog">
    <div class="dialog task-add-dialog rm-dialog" role="dialog" aria-modal="true" aria-labelledby="rm-dialog-heading" data-key="reminder-${escapeHtml(dialog.kind)}-${escapeHtml(record.id)}">
      <header class="task-add-head">
        <h2 id="rm-dialog-heading">${heading}</h2>
        <button type="button" class="icon-btn" data-action="close-reminder-dialog" aria-label="Close">${iconSvg('close', 16)}</button>
      </header>
      <form id="reminder-row-form" class="task-add-form">
        ${body}
        <footer class="task-add-foot">
          <button type="button" class="btn" data-action="close-reminder-dialog">Cancel</button>
          <button type="submit" class="btn is-first">${dialog.kind === 'delete' ? 'Delete' : 'Save'}</button>
        </footer>
      </form>
    </div>
  </div>`;
}
