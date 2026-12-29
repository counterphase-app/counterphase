import { designSurface } from '../../design/production.js';
import { isNoReply } from './kinds.js';
import { canAskAbout, isAskMinimised, renderAskDock, renderAskFold, renderItemSuggestions } from '../ask/dock.js';
import { hasAi, hasSuggestions } from '../ask/words.js';
import { mailKind } from './kinds.js';
import { renderQuickReplies, replyMic } from './replyBar.js';
import { renderReplyBox } from './replyBox.js';
import { renderAssist } from './replyAssist.js';
import { senderName } from './views.js';
import { renderSignatureIdea } from './signature.js';
/** Where the person writes: under the mail that it answers, or on its own for a new mail and in Drafts. */
import { isForAgent, renderReplies } from './voice.js';
import { escapeHtml } from '../../shared/html.js';
import { mailBodyHtml } from '../../shared/mail-format.js';
import { iconSvg } from '../../shared/icons.js';
import { withMic } from '../../shared/dictation/mic.js';
import { isOfflineState } from '../../state/connectivity.js';
import { mailTime } from './list.js';
import { addressIn, nameIn, peopleIn, recipientParts } from './people.js';

const button = (action, id, label, { icon = '', kind = '', more = '' } = {}) =>
  `<button type="button" class="btn ${kind}" data-action="${action}" data-id="${escapeHtml(id)}" ${more}>${icon ? iconSvg(icon, 16) : ''}<span>${label}</span></button>`;
const quiet = (action, id, label, more = '') => `<button type="button" class="text-btn" data-action="${action}" data-id="${escapeHtml(id)}" ${more}>${label}</button>`;

export function canForward(state, item) {
  const mail = item?.mail;
  return state.section === 'mail' && state.mail.isOn && !state.isReadOnly && !state.mail.writing
    && Boolean(mail?.box) && !mail.writing;
}

export function canReplyAll(state, item) {
  return canForward(state, item) && !state.mailSelection?.ids.size && !state.mail.opening;
}

export function renderForwardProblem(state, item) {
  const problem = state.mail.forwardProblem;
  if (problem?.id !== item.id || !canForward(state, item)) return '';
  return `<div class="answer"><p class="mail-note" role="status">${escapeHtml(problem.message)}</p>
    ${button('mail-forward-without-files', item.id, 'Open draft without attachments', { more: state.mail.forwarding ? 'disabled' : '' })}</div>`;
}

/** The answer under an open mail, or the way to start one. */
export function renderAnswer(state, item) {
  const forward = state.mail.drafts[state.mail.writing]?.draft.forward;
  if (forward?.origin === item.id) return renderCompose(state, state.mail.writing);
  const id = state.mail.details[item.id]?.answer;
  const answer = id && !state.mail.drafts[id]?.isClosed ? id : '';
  if (answer && state.ask?.context?.id === item.id && state.ask.context.kind === 'reply' && state.panel.isOpen && state.panel.tab === 'ask') return '';
  if (!answer && (isNoReply(item, state.mail.details[item.id]) || ['drafts', 'junk'].includes(item.mail?.box))) return '';
  if (!answer && mailKind(item) !== 'person') {
    if (state.isServerMode && state.section === 'mail') return '';
    if (state.isReadOnly || item.private || item.localLabel?.localOnly || !state.server?.ask) return '';
    return `<div class="answer">${renderAskDock(state, item)}</div>`;
  }
  const quick = renderQuickReplies(state, item);
  const alternatives = quick ? '' : renderReplies(state, item);
  if (answer) return state.mail.drafts[answer] ? (state.section === 'mail' ? quick : alternatives) + renderReply(state, answer, item) : '<p class="mail-note" role="status">Opening your draft…</p>';
  if (state.isReadOnly) return '';
  const isOpening = state.mail.opening === item.id;
  const name = escapeHtml(senderName(item));
  // The bar to write back stays. The suggested questions above it follow the choice for the Ask bar.
  const hasIdeas = canAskAbout(state, item) && hasAi(state) && hasSuggestions(item);
  const askButton = hasIdeas && isAskMinimised(state, item)
    ? `<button type="button" class="ib" data-action="ask-bar-open" data-id="${escapeHtml(item.id)}" aria-expanded="false" aria-label="Show suggested questions" title="Show suggested questions">${iconSvg('ask', 17)}</button>`
    : canAskAbout(state, item) ? `<button type="button" class="ib mob" data-action="open-ask" data-id="${escapeHtml(item.id)}" aria-label="Open Ask">${iconSvg('ask', 17)}</button>${hasIdeas ? renderAskFold(state, item) : ''}` : '';
  if (state.isServerMode && state.section === 'mail') return `<div class="mail-write">
    ${quick}
    ${hasIdeas && !isAskMinimised(state, item) ? renderItemSuggestions(state, item) : ''}
    <div class="cmp reply-dock-field">${button('mail-answer', item.id, isOpening ? 'Opening…' : `Write to ${name}`, { icon: 'reply', more: isOpening ? 'disabled' : '' })}
    ${isOpening ? '' : replyMic(item.id)}
    ${askButton}</div>
  </div>`;
  return `<div class="answer">
    ${quick || alternatives}
    <div class="reply-dock-field">${button('mail-answer', item.id, isOpening ? 'Opening…' : `Write to ${name}`, { icon: 'reply', more: isOpening ? 'disabled' : '' })}
    ${isOpening ? '' : replyMic(item.id)}</div>
  </div>`;
}

/** The short reply while it is a draft that a suggestion started; the full composer otherwise, and for what is on its way. */
function renderReply(state, id, item) {
  const one = state.mail.drafts[id];
  if (!one.isShort || state.section !== 'mail' || !['draft', 'refused'].includes(one.draft.state)) return renderCompose(state, id);
  const busy = one.isAsked ? 'disabled' : '';
  return `<div class="short-reply">${renderReplyBox(state, id, { label: `Reply to ${senderName(item)}` })}
    <div class="compose-foot">${button('draft-send', id, one.isAsked ? 'Saving…' : 'Send', { icon: 'up', kind: 'is-first', more: `aria-keyshortcuts="Meta+Enter Control+Enter" ${busy}` })}
    <span class="compose-save" role="status">${one.save ? SAVES[one.save] : one.draft.isFresh ? '' : 'Saved as a draft'}</span></div></div>`;
}

const HEADS = { draft: 'Draft', refused: 'Not sent', unsure: 'Send unconfirmed', waiting: 'On its way', queued: 'Waiting to send', sending: 'On its way', sent: 'Sent' };

/** A new mail, or one of the list of drafts, in the place of the open item. */
export function renderWriting(state, id, { expandedReply = false } = {}) {
  const one = state.mail.drafts[id];
  const { reply, forward, state: how = 'draft', isFresh } = one?.draft || {};
  const isNew = !reply && how === 'draft' && (isFresh || state.mail.writing === id);
  const title = how === 'draft' && forward ? 'Forward message' : isNew ? 'New message' : how === 'draft' && reply ? 'Your reply' : HEADS[how];
  const backAction = expandedReply ? 'draft-collapse' : state.mail.writing === id ? 'mail-close' : 'close-detail';
  const backAttrs = expandedReply ? `data-action="${backAction}" data-id="${escapeHtml(id)}"` : `data-action="${backAction}"`;
  const content = `
    <div class="reader-back"><button type="button" class="back-pill" ${backAttrs}>${iconSvg('back', 16)}<span>${expandedReply ? 'Message' : 'Mail'}</span></button></div>
    <div tabindex="-1" class="reader-in compose-pane-in">
      <h1 class="sr-only detail-title">${title}</h1>
      ${one ? renderCompose(state, id, { fullPane: true }) : '<p class="mail-note" role="status">Opening your draft…</p>'}
    </div>`;
  return state.isServerMode && state.section === 'mail'
    ? designSurface(state, content, 'detail-col kind-mail is-writing', title)
    : `<section class="detail-col kind-mail is-writing" aria-label="${title}">${content}</section>`;
}

export function renderCompose(state, id, { fullPane = false } = {}) {
  const one = state.mail.drafts[id];
  const { draft } = one;
  const isReply = Boolean(draft.reply);
  const isOpen = ['draft', 'refused'].includes(draft.state);
  const designed = state.isServerMode && state.section === 'mail';
  const isExpanded = fullPane && state.mail.expanded === id;
  const headingTitle = draft.forward ? 'Forward message' : draft.reply?.all ? 'Reply all' : isReply ? 'Reply' : 'New message';
  const expandControl = isReply && !fullPane
    ? `<button type="button" class="btn quiet compose-expand" data-action="draft-expand" data-id="${escapeHtml(id)}" title="Expand (⌘/Ctrl+Shift+E)" aria-label="Expand" aria-keyshortcuts="Meta+Shift+E Control+Shift+E">${iconSvg('grow', 15)}<span>Expand</span></button>`
    : isExpanded
      ? `<button type="button" class="btn quiet compose-collapse" data-action="draft-collapse" data-id="${escapeHtml(id)}" title="Collapse (Esc)" aria-label="Collapse" aria-keyshortcuts="Escape">${iconSvg('down', 15)}<span>Collapse</span></button>`
      : '';
  const extras = isOpen ? renderBodyExtras(state, one, id, { fullPane }).trim() : '';
  return `
    <section class="compose tone-mail ${designed ? 'route-reply' : ''} ${fullPane ? 'is-fullpane' : 'is-inline'} is-${draft.state}" aria-label="${isReply ? 'Your reply' : 'Your message'}" data-draft-id="${escapeHtml(id)}" data-key="compose-${escapeHtml(id)}-${one.epoch}-${isOpen}">
      ${renderState(state, one, id)}
      ${isOpen ? `<div class="${designed && !fullPane ? 'dc compose-card' : 'compose-card'}">
        <div class="compose-top">
          <div class="compose-heading">
            <div class="compose-heading-title">
              <b>${headingTitle}</b>
              ${fullPane && isReply && draft.reply?.title ? `<span class="compose-about">Re: ${escapeHtml(draft.reply.title)}</span>` : ''}
            </div>
            <div class="compose-heading-acts">
              ${expandControl}
              <button type="button" class="icon-btn" data-action="draft-close" data-id="${escapeHtml(id)}" title="Close and keep draft" aria-label="Close and keep draft">${iconSvg('close', 17)}</button>
            </div>
          </div>
          ${renderHeaderFields(state, one, id)}
          ${renderFormat(one.isAsked)}
        </div>
        <div class="compose-body compose-scroll">
          ${withMic(`<mail-body-editor id="draft-text" data-id="${escapeHtml(id)}" role="textbox" aria-multiline="true" aria-label="${draft.reply ? 'Your reply' : 'Your message'}" contenteditable="${!one.isAsked}" aria-readonly="${Boolean(one.isAsked)}" spellcheck="true">${mailBodyHtml(one.fields.text, one.fields.marks, { editor: true, images: draft.files })}</mail-body-editor>`)}
        </div>
        ${fullPane ? '' : renderSignatureIdea(state, id)}
        ${extras ? `<div class="compose-extras">${extras}</div>` : ''}
        ${draft.forward ? '' : renderAssist(state, id)}
        ${renderFoot(state, one, id, { fullPane })}
        <div class="compose-drop-target" aria-hidden="true">${iconSvg('paperclip', 18)}Drop files to attach</div>
      </div>${discardDialog(id)}` : `<div class="compose-readonly">${renderReadOnly(one)}</div>`}
    </section>`;
}

function discardDialog(id) {
  return `<dialog class="compose-link compose-discard" aria-labelledby="compose-discard-title" data-kept>
    <form method="dialog">
      <h2 id="compose-discard-title">Discard this draft?</h2>
      <div>
        <button type="submit" class="btn" value="keep" autofocus>Keep draft</button>
        <button type="button" class="btn is-first" data-action="draft-discard-confirm" data-id="${escapeHtml(id)}">Discard draft</button>
      </div>
    </form>
  </dialog>`;
}

// ---- Writing ------------------------------------------------------------------------------------

/** Who else got the mail and is in neither To nor Cc, as they stand there. */
export function missingPeople({ reply }, { to, cc, bcc = '' }) {
  const there = peopleIn([to, cc, bcc].join(', ')).map(addressIn);
  return peopleIn(reply?.everyone || '').filter((one) => !there.includes(addressIn(one)));
}

export function renderFrom(accounts, source, id, busy) {
  const account = accounts.find((one) => one.source === source);
  if (accounts.length < 2 || !account) {
    return `<div class="compose-line"><span class="compose-label">From</span>
      <span class="compose-account">${escapeHtml(account?.label || 'Account unavailable')}</span></div>`;
  }
  return `<div class="compose-line"><label for="draft-account">From</label>
    <select id="draft-account" data-action="draft-account" data-id="${escapeHtml(id)}" ${busy ? 'disabled' : ''}>${accounts.map(({ source: value, label }) =>
      `<option value="${escapeHtml(value)}" ${value === source ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}</select></div>`;
}

function replyHelper(state, id) {
  const { draft, instruction = '', preview, isPreparing, previewError } = state.mail.drafts[id];
  const item = state.items?.find(item => item.id === draft.reply.id);
  if (!item || state.isReadOnly || !isForAgent(state, item)) return '';
  return `<div class="compose-line reply-instruction">
    ${withMic(`<input id="draft-instruction" data-id="${escapeHtml(id)}" aria-label="Reply instruction" maxlength="500" autocomplete="off"
      placeholder="What should the reply say?" value="${escapeHtml(instruction)}" ${isPreparing ? 'readonly' : ''}>`)}
    ${button('draft-preview', id, isPreparing ? 'Writing…' : 'Preview reply', { more: isPreparing ? 'disabled' : '' })}
  </div><div role="status" class="compose-hint">${preview ? `<span>${escapeHtml(preview)}</span>${button('draft-insert', id, 'Add to draft')}` : escapeHtml(previewError || '')}</div>`;
}

function renderHeaderFields(state, { draft, fields, hasCc, hasBcc, typingRecipient, isAsked, isAttaching }, id) {
  const accounts = state.server?.mail?.list || [];
  const others = missingPeople(draft, fields);
  const showsCc = hasCc || Boolean(fields.cc);
  const showsBcc = hasBcc || Boolean(fields.bcc);
  const toggles = [
    showsCc ? '' : quiet('draft-cc', id, 'Cc', 'aria-label="Add Cc"'),
    showsBcc ? '' : quiet('draft-bcc', id, 'Bcc', 'aria-label="Add Bcc"'),
  ].join('');
  return `
    ${renderFrom(accounts, fields.account, id, isAsked || isAttaching)}
    ${renderPeople(state, id, 'to', 'To', fields.to, isAsked, typingRecipient?.to, toggles, draft.reply?.isElsewhere)}
    ${renderAdded(fields, id)}
    ${showsCc ? renderPeople(state, id, 'cc', 'Cc', fields.cc, isAsked, typingRecipient?.cc) : ''}
    ${showsBcc ? renderPeople(state, id, 'bcc', 'Bcc', fields.bcc, isAsked, typingRecipient?.bcc) : ''}
    ${others.length ? `<p class="compose-hint"><span>Also on this mail, but not on your reply: ${others.map((one) => `<b>${escapeHtml(one)}</b>`).join(', ')}</span>${quiet('draft-everyone', id, others.length === 1 ? 'Add to Cc' : 'Add all to Cc')}</p>` : ''}
    <div class="compose-line"><label for="draft-subject">Subject</label>${withMic(`<input id="draft-subject" data-id="${escapeHtml(id)}" type="text" maxlength="300" value="${escapeHtml(fields.subject)}" ${isAsked ? 'readonly' : ''} autocomplete="off" />`)}</div>
    ${draft.reply && !isAsked && state.section !== 'mail' ? replyHelper(state, id) : ''}`;
}

function renderBodyExtras(state, { draft, fields, isAsked, isAttaching }, id, { fullPane = false } = {}) {
  return `
    ${draft.forward?.omittedAttachments ? '<p class="compose-hint">Original attachments were left out.</p>' : ''}
    ${renderQuote(state, draft, fields, id, true, { fullPane })}
    ${renderDraftFiles(draft.files, id, !isAsked && !isAttaching)}`;
}

function renderFormat(isAsked) {
  const disabled = isAsked ? 'disabled' : '';
  const tool = (command, label, icon, shortcut = '', toggle = true) =>
    `<button type="button" class="icon-btn" data-format="${command}" data-format-icon="${icon}" aria-label="${label}" title="${label}${shortcut ? ` (${shortcut})` : ''}" ${toggle ? 'aria-pressed="false"' : ''} ${shortcut ? `aria-keyshortcuts="Meta+${shortcut.slice(7)} Control+${shortcut.slice(7)}"` : ''} ${disabled}>${iconSvg(icon, 16)}</button>`;
  return `
    <div class="compose-format" role="group" aria-label="Text formatting">
      <button type="button" class="btn format-choice" data-format="textStyle" aria-label="Text style" aria-haspopup="menu" title="Text style" ${disabled}>
        <span data-format-display data-kept>Default · 16 px</span>${iconSvg('down', 13)}
      </button>
      ${tool('bold', 'Bold', 'format-bold', '⌘/Ctrl+B')}
      ${tool('italic', 'Italic', 'format-italic', '⌘/Ctrl+I')}
      ${tool('underline', 'Underline', 'format-underline', '⌘/Ctrl+U')}
      ${tool('strikeThrough', 'Strikethrough', 'format-strike', '⌘/Ctrl+Shift+X')}
      ${tool('insertUnorderedList', 'Bulleted list', 'format-bullets', '⌘/Ctrl+Shift+8')}
      ${tool('insertOrderedList', 'Numbered list', 'format-numbers', '⌘/Ctrl+Shift+7')}
      ${tool('quote', 'Block quote', 'format-quote')}
      ${tool('link', 'Insert or edit link', 'link', '⌘/Ctrl+K', false)}
      <button type="button" class="icon-btn format-colour" data-format="textColour" aria-label="Text colour" aria-haspopup="menu" title="Text colour" ${disabled}><span data-format-swatch data-kept aria-hidden="true"></span></button>
      ${tool('clear', 'Clear formatting', 'format-clear', '', false)}
      <button type="button" class="icon-btn format-more" data-format="more" aria-label="More formatting" aria-haspopup="menu" title="More formatting" data-overflowed ${disabled}>${iconSvg('dots', 16)}</button>
    </div>
    <dialog class="compose-link" aria-labelledby="compose-link-title" data-kept>
      <form>
        <h2 id="compose-link-title">Insert link</h2>
        <label>Web address <input type="text" inputmode="url" autocomplete="off" maxlength="2048" aria-describedby="compose-link-feedback"></label>
        <p id="compose-link-feedback" role="alert"></p>
        <div>
          <button type="button" class="btn" data-close-link>Cancel</button>
          <button type="button" class="btn" data-remove-link>Remove link</button>
          <button type="submit" class="btn is-first">Save link</button>
        </div>
      </form>
    </dialog>`;
}

/** The person looks at every address that an agent put there. */
function renderAdded({ to, cc, byAgent = '' }, id) {
  const added = byAgent.split(',').filter(Boolean);
  const names = peopleIn(`${to}, ${cc}`).filter((one) => added.includes(addressIn(one)));
  return names.length ? `<p class="compose-hint is-added">${iconSvg('need', 14)}<span>Your agent added: ${names.map((one) => `<b>${escapeHtml(one)}</b>`).join(', ')}</span>${quiet('draft-checked', id, 'That’s right')}</p>` : '';
}

export function renderPeople(state, id, field, label, value = '', isAsked, typing, more = '', isElsewhere = false) {
  const suggest = state.mail.suggest?.id === id && state.mail.suggest.field === field ? state.mail.suggest : null;
  const list = `draft-${field}-people`;
  const { chips, pending } = recipientParts(value, typing);
  return `
    <div class="compose-line is-people">
      <label for="draft-${field}">${label}</label>
      <div class="compose-recipients">
        ${chips.map((person, index) => `<span class="recipient-chip" title="${escapeHtml(person)}">
          <span>${escapeHtml(nameIn(person))}</span>
          ${isAsked ? '' : `<button type="button" class="icon-btn" data-action="draft-remove-person" data-id="${escapeHtml(id)}" data-field="${field}" data-n="${index}" aria-label="Remove ${escapeHtml(person)}">${iconSvg('close', 12)}</button>`}
        </span>`).join('')}
        <textarea id="draft-${field}" data-id="${escapeHtml(id)}" rows="1" inputmode="email" ${isAsked ? 'readonly' : ''} autocomplete="off" autocapitalize="off" spellcheck="false" role="combobox" aria-autocomplete="list"
          ${isElsewhere ? 'aria-describedby="draft-reply-address"' : ''} aria-expanded="${Boolean(suggest)}" aria-controls="${list}" ${suggest ? `aria-activedescendant="${list}-${suggest.index}"` : ''}>${escapeHtml(pending)}</textarea>
      </div>
      ${more}
      ${isElsewhere ? `<small class="compose-address-note" id="draft-reply-address" title="This reply goes to a different address from the sender’s. Check the recipient before sending.">${iconSvg('need', 13)}Different reply address</small>` : ''}
      <ul class="compose-people" id="${list}" role="listbox" aria-label="People from your mail" ${suggest ? '' : 'hidden'}>${(suggest?.people || []).map(({ name, address }, index) => `
        <li id="${list}-${index}" role="option" aria-selected="${index === suggest.index}" data-action="draft-person" data-n="${index}"><b>${escapeHtml(name || address)}</b>${name ? `<span>${escapeHtml(address)}</span>` : ''}</li>`).join('')}</ul>
    </div>`;
}

function renderQuote(state, { quote, forward, reply }, { hasQuote }, id, canEdit = true, { fullPane = false } = {}) {
  const original = reply && fullPane ? state?.items?.find((one) => one.id === reply.id) : null;
  const originalDetail = original ? state?.mail?.details?.[original.id] : null;
  if (!quote) {
    if (!original) return '';
    const originalBody = originalDetail?.text || original.body || '';
    const intro = [reply.author || senderName(original), reply.title || original.title].filter(Boolean).join(' — ');
    return `<div class="compose-quote is-original">
      <details class="mail-quote"><summary><span class="quote-closed">Show original</span><span class="quote-open">Hide original</span></summary><blockquote>${intro ? `<p>${escapeHtml(intro)}</p>` : ''}${originalBody ? `<p>${escapeHtml(originalBody).replaceAll('\n', '<br>')}</p>` : ''}</blockquote></details>
    </div>`;
  }
  if (!hasQuote && !canEdit) return '';
  if (!hasQuote) {
    const toggle = `<p class="compose-hint">${quiet('draft-quote', id, forward ? 'Include original message' : 'Quote the mail')}</p>`;
    if (!original) return toggle;
    const originalBody = originalDetail?.text || original.body || quote.text || '';
    return `<div class="compose-quote is-original">
      <details class="mail-quote"><summary><span class="quote-closed">Show original</span><span class="quote-open">Hide original</span></summary><blockquote><p>${escapeHtml(quote.intro).replaceAll('\n', '<br>')}</p><p>${escapeHtml(originalBody).replaceAll('\n', '<br>')}</p></blockquote></details>
      ${quiet('draft-quote', id, 'Quote the mail')}
    </div>`;
  }
  const closedLabel = fullPane && reply ? 'Show original' : forward ? 'Show original message' : 'Show quoted text';
  const openLabel = fullPane && reply ? 'Hide original' : forward ? 'Hide original message' : 'Hide quoted text';
  return `
    <div class="compose-quote${fullPane && reply ? ' is-original' : ''}">
      <details class="mail-quote"><summary><span class="quote-closed">${closedLabel}</span><span class="quote-open">${openLabel}</span></summary><blockquote><p>${escapeHtml(quote.intro).replaceAll('\n', '<br>')}</p><p>${escapeHtml(quote.text).replaceAll('\n', '<br>')}</p></blockquote></details>
      ${canEdit ? quiet('draft-quote', id, 'Leave it out', 'aria-label="Leave the quoted text out"') : ''}
    </div>`;
}

const SAVES = { typing: 'Not saved yet', saving: 'Saving…', failed: 'Not saved' };

function renderDraftFiles(files = [], id = '', canRemove = false) {
  if (!files.length) return '';
  return `
    <ul class="compose-files" aria-label="Attachments">
      ${files.map((file) => `
        <li class="compose-file ${file.addedBy ? 'is-agent' : ''}">
          ${iconSvg('paperclip', 14)}
          <span class="file-name">${escapeHtml(file.name)}</span>
          <span class="file-size">${escapeHtml(file.size || '')}</span>
          ${file.addedBy ? `<span class="compose-file-agent" title="Added by ${escapeHtml(file.addedBy)}">Added by ${escapeHtml(file.addedBy)}</span>` : ''}
          ${canRemove ? `<button type="button" class="icon-btn" data-action="draft-unattach" data-id="${escapeHtml(id)}" data-file-id="${escapeHtml(file.id)}" title="Remove ${escapeHtml(file.name)}" aria-label="Remove ${escapeHtml(file.name)}">${iconSvg('close', 14)}</button>` : ''}
        </li>`).join('')}
    </ul>`;
}

function renderFoot(state, { draft, save, isAsked, isLost, isAttaching, conflict, message }, id, { fullPane = false } = {}) {
  const words = isAttaching ? 'Updating attachments…' : save ? SAVES[save] : draft.isFresh ? '' : 'Saved as a draft';
  const busy = isAsked || conflict || isAttaching ? 'disabled' : '';
  const offline = isOfflineState(state);
  const canQueue = !state.server?.problem;
  const sendLabel = isAsked ? (isLost ? 'Asking…' : 'Saving…') : '';
  return `
    <div class="compose-foot">
      ${offline
        ? canQueue
          ? button('draft-send-online', id, sendLabel || 'Send when back online', { icon: 'later', kind: 'is-first', more: `aria-keyshortcuts="Meta+Enter Control+Enter" ${busy}` })
          : '<span class="compose-save" role="status">Reconnect to Counterphase to send.</span>'
        : button('draft-send', id, sendLabel || (draft.state === 'refused' ? 'Try again' : 'Send'), { icon: 'up', kind: 'is-first', more: `aria-keyshortcuts="Meta+Enter Control+Enter" ${busy}` })
          + (draft.reply ? button('draft-send-archive', id, 'Send and archive', { more: busy }) : '')}
      <button type="button" class="btn compose-attach" data-action="draft-attach" data-id="${escapeHtml(id)}" title="Attach file" aria-label="Attach file" ${busy}>${iconSvg('paperclip', 16)}<span>Attach file</span></button>
      <input id="draft-file-input" type="file" data-action="draft-file-input" data-id="${escapeHtml(id)}" multiple hidden />
      ${fullPane ? renderSignatureIdea(state, id) : ''}
      <span class="compose-save ${save === 'failed' ? 'is-problem' : ''}" role="status">${words}${save === 'failed' && message ? `. ${escapeHtml(message)}` : ''}</span>
      <button type="button" class="icon-btn" data-action="draft-bin" data-id="${escapeHtml(id)}" title="Discard draft" aria-label="Discard draft" ${busy}>${iconSvg('trash', 17)}</button>
    </div>`;
}

// ---- On its way, and what can go wrong ------------------------------------------------------------

const box = (kind, title, text, buttons = '') => `<div class="compose-state is-${kind}" role="${kind === 'problem' ? 'alert' : 'status'}"><b>${title}</b>${text ? `<p>${text}</p>` : ''}${buttons ? `<div class="compose-acts">${buttons}</div>` : ''}</div>`;

/** As the server gives it, see UNDO_MS in outbox.mjs. */
const UNDO_MS = 10_000;
/** The page asks this often, so the line drains to where it will be at the next answer. */
const STEP_MS = 600;

/** On its way: one calm line with what can still be done, and for the seconds before it goes a line that drains. */
const going = (title, text = '', button = '', leftMs) => `<div class="compose-state is-going" role="status">
  <div class="compose-going"><div><b>${title}</b>${text ? `<p>${text}</p>` : ''}</div>${button}</div>
  ${leftMs === undefined ? '' : `<svg class="compose-drain" viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true"><rect height="1" width="${Math.round(Math.max(0, leftMs - STEP_MS) / UNDO_MS * 1000) / 10}"/></svg>`}
</div>`;

/** The seconds count down to see. Read aloud it is said once. */
const renderLeft = (leftMs) => `<span aria-hidden="true">Sending in ${Math.max(1, Math.ceil(leftMs / 1000))} s</span><span class="sr-only">Sends in 10 seconds</span>`;

function renderState(state, one, id) {
  const { draft, conflict, problem, isLooking, isLost } = one;
  if (isLost) return going('Perhaps on its way', 'Counterphase did not answer. This page keeps asking whether your mail is being sent.');
  if (conflict) {
    return box('problem', 'This draft was changed in another window', `There it now says: “${escapeHtml(conflict.text.trim().slice(0, 160) || '(no text)')}”`,
      button('draft-both', id, 'Keep both') + button('draft-theirs', id, 'Use the other one'));
  }
  if (problem) return box('problem', escapeHtml(problem), '');
  switch (draft.state) {
    // That it can be held for review is said when it happened: then it is "Not sent", with the reason.
    case 'waiting': return going(renderLeft(draft.leftMs), 'It still sends if you close this page.', button('draft-unsend', id, 'Undo', { icon: 'undo', more: 'aria-label="Undo send"' }), draft.leftMs);
    case 'queued': return going('Waiting to send', draft.problem?.text ? `${escapeHtml(draft.problem.text)} Counterphase will try to send this when you’re back online. If it stays queued for 24 hours, review the draft before sending.` : 'Counterphase will try to send this when you’re back online. If it stays queued for 24 hours, review the draft before sending.', button('draft-cancel', id, 'Cancel', { icon: 'undo' }));
    case 'sending': return going('Sending…', draft.isSlow ? 'Your mail server has the mail, but has not confirmed it yet. That can take up to 10 minutes. You can close this page.' : '');
    case 'sent': return going(`Sent ${escapeHtml(mailTime(draft.sentAt))}`);
    case 'refused': {
      const title = draft.problem?.kind === 'overdue' ? 'Check before sending' : 'Not sent. Your draft is here.';
      const action = draft.problem?.kind === 'signin'
        ? '<button type="button" class="btn" data-action="open-mail"><span>Mail accounts</span></button>'
        : draft.problem?.kind === 'temporary' && !state.server?.problem
          ? button('draft-send-online', id, 'Send when back online', { icon: 'later', kind: 'is-first' })
          : '';
      return box('problem', title, escapeHtml(draft.problem?.text || ''), action);
    }
    case 'unsure': return renderUnsure(draft, id, isLooking, isOfflineState(state));
    default: return '';
  }
}

function renderUnsure({ canAsk, hasLooked, problem }, id, isLooking, offline) {
  if (!canAsk) return box('problem', 'Was this sent?', 'The connection dropped while sending. Checking your Sent folder…');
  const found = hasLooked
    ? 'It’s not in your Sent folder, but it may still have arrived. Check before sending it again.'
    : 'Counterphase couldn’t check your Sent folder. Check it before sending again.';
  return box('problem', 'Was this sent?', `${problem ? `${escapeHtml(problem.text)} ` : ''}${found}`,
    button('draft-look', id, isLooking ? 'Looking…' : 'Look again', { more: isLooking ? 'disabled' : '' }) + button('draft-arrived', id, 'It was sent') + (offline ? '' : button('draft-again', id, 'Send again', { icon: 'up' })));
}

function forwardIdentity({ forward }) {
  return `<div class="compose-line"><span class="compose-label">From</span><span class="compose-account">${escapeHtml(forward.address)}</span></div>`;
}

function renderReadOnly({ draft }) {
  const people = (label, text = '') => {
    const all = peopleIn(text || '');
    return all.length ? `<div class="compose-line is-people"><span class="compose-label">${label}</span><div class="compose-recipients">${all.map((person) => `<span class="recipient-chip" title="${escapeHtml(person)}"><span>${escapeHtml(nameIn(person))}</span></span>`).join('')}</div></div>` : '';
  };
  const line = (label, text) => (text ? `<div class="compose-line"><span class="compose-label">${label}</span><span class="compose-value">${escapeHtml(text)}</span></div>` : '');
  return `${draft.forward ? forwardIdentity(draft) : ''}${people('To', draft.to)}${people('Cc', draft.cc)}${people('Bcc', draft.bcc)}${draft.reply ? '' : line('Subject', draft.subject)}<div class="compose-text">${mailBodyHtml(draft.text, draft.marks)}</div>${renderDraftFiles(draft.files, draft.id, false)}${draft.forward ? renderQuote(null, draft, draft, draft.id, false) : ''}`;
}

