/**
 * The short reply, where a mail is answered without the full composer (the Brief row): who it goes to in one line, which
 * opens into To, Cc, Bcc, Subject and From; bold and italic; and the way into the full composer with all of it. It is the
 * same draft as the composer's, with the composer's fields and their handlers, so whatever is written here is there too.
 */
import { missingPeople, renderFrom, renderPeople } from './compose.js';
import { renderAssist } from './replyAssist.js';
import { peopleIn } from './people.js';
import { renderMic, withMic } from '../../shared/dictation/mic.js';
import { renderSignatureIdea } from './signature.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { mailBodyHtml } from '../../shared/mail-format.js';

const nameOf = (person) => person.replace(/\s*<[^<>]+>$/, '').replace(/^"|"$/g, '') || person;

/** “To Tari · from Home”, or “To Tari and 2 others · from Home”. */
export function replyLine(state, { fields }) {
  const people = peopleIn(fields.to || '');
  const others = peopleIn(`${fields.cc || ''}, ${fields.bcc || ''}`).length + Math.max(0, people.length - 1);
  const to = people.length ? `${nameOf(people[0])}${others ? ` and ${others} ${others === 1 ? 'other' : 'others'}` : ''}` : 'no one yet';
  const account = (state.server?.mail?.list || []).find(({ source }) => source === fields.account)?.label;
  return { to, account };
}

/** @param {any} state @param {string} id   The draft @param {{ label: string }} options   `label` names the field for a screen reader */
export function renderReplyBox(state, id, { label }) {
  const one = state.mail.drafts[id];
  const { draft, fields, hasFields, isAsked, typingRecipient } = one;
  const busy = Boolean(isAsked);
  const { to, account } = replyLine(state, one);
  const others = draft.reply ? missingPeople(draft, fields) : [];
  const showsCc = one.hasCc || Boolean(fields.cc);
  const showsBcc = one.hasBcc || Boolean(fields.bcc);
  const toggles = [
    showsCc ? '' : `<button type="button" class="btn quiet" data-action="draft-cc" data-id="${escapeHtml(id)}" aria-label="Add Cc">Cc</button>`,
    showsBcc ? '' : `<button type="button" class="btn quiet" data-action="draft-bcc" data-id="${escapeHtml(id)}" aria-label="Add Bcc">Bcc</button>`,
  ].join('');
  const fieldsHtml = hasFields ? `<div class="rb-fields" id="reply-fields-${escapeHtml(id)}">
    ${renderFrom(state.server?.mail?.list || [], fields.account, id, busy)}
    ${renderPeople(state, id, 'to', 'To', fields.to, busy, typingRecipient?.to, toggles)}
    ${showsCc ? renderPeople(state, id, 'cc', 'Cc', fields.cc, busy, typingRecipient?.cc) : ''}
    ${showsBcc ? renderPeople(state, id, 'bcc', 'Bcc', fields.bcc, busy, typingRecipient?.bcc) : ''}
    <div class="compose-line"><label for="draft-subject">Subject</label>${withMic(`<input id="draft-subject" data-id="${escapeHtml(id)}" type="text" maxlength="300" value="${escapeHtml(fields.subject || '')}" ${busy ? 'readonly' : ''} autocomplete="off">`)}</div>
  </div>` : '';
  const tool = (command, name, icon, key) => `<button type="button" class="icon-btn" data-format="${command}" aria-label="${name}" title="${name} (⌘/Ctrl+${key})" aria-pressed="false" aria-keyshortcuts="Meta+${key} Control+${key}" ${busy ? 'disabled' : ''}>${iconSvg(icon, 15)}</button>`;
  return `<section class="compose reply-box" aria-label="${escapeHtml(label)}" data-draft-id="${escapeHtml(id)}" data-key="reply-box-${escapeHtml(id)}-${one.epoch}">
  <div class="rb-head">
    <button type="button" class="rb-to" data-action="reply-box-fields" data-id="${escapeHtml(id)}" aria-expanded="${Boolean(hasFields)}" aria-controls="reply-fields-${escapeHtml(id)}">To <b>${escapeHtml(to)}</b>${account ? ` · from ${escapeHtml(account)}` : ''}${iconSvg('down', 12)}</button>
    ${others.length && !busy ? `<button type="button" class="btn quiet" data-action="draft-everyone" data-id="${escapeHtml(id)}" title="Also to ${escapeHtml(others.map(nameOf).join(', '))}">Reply all</button>` : ''}
    <div class="compose-format rb-format" role="group" aria-label="Text formatting">${tool('bold', 'Bold', 'format-bold', 'B')}${tool('italic', 'Italic', 'format-italic', 'I')}</div>
  </div>
  ${fieldsHtml}
  <div class="rb-text"><mail-body-editor id="draft-text" data-id="${escapeHtml(id)}" role="textbox" aria-multiline="true" aria-label="${escapeHtml(label)}" contenteditable="${!busy}" aria-readonly="${busy}" spellcheck="true">${mailBodyHtml(fields.text, fields.marks, { editor: true, images: draft.files })}</mail-body-editor>${renderMic()}</div>
  ${renderSignatureIdea(state, id)}
  ${renderAssist(state, id)}
  <button type="button" class="rb-full" data-action="reply-box-full" data-id="${escapeHtml(id)}" title="Expand (⌘/Ctrl+Shift+E)" aria-keyshortcuts="Meta+Shift+E Control+Shift+E">${iconSvg('grow', 13)} Expand</button>
</section>`;
}
