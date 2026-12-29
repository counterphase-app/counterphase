import { focusButton } from './article.js';
import { summaryButton } from './summaryControl.js';
import { renderReaderQuickActions } from '../places/feed/quickActions.js';
import { displayUrlHost, escapeHtml, isSafeExternalHref } from '../shared/html.js';
import { isGrokX } from '../shared/xPost.js';
import { isAddedToday, isInBrief } from '../places/brief/page.js';
import { renderMailCommands } from '../places/mail/commands.js';
import { renderNoteButton } from '../places/saved/itemNotes.js';
import { iconSvg } from '../shared/icons.js';
import { isFeedItem } from '../places/feed/edition.js';
import { shortcutLabelOf } from '../shared/shortcuts.js';

const TONES = { mail: 'mail', event: 'today', note: 'saved' };

/** What can be done with the open item. The first is what people do most with this kind, the rest is behind the dots. */
export function renderCommands(state, item) {
  if (state.isReadOnly) return '<p class="reader-note">Read only</p>';
  const id = escapeHtml(item.id);
  const k = (cmd) => escapeHtml(shortcutLabelOf(state.shortcuts, cmd));
  const act = (action, icon, label, key, { isFirst = false, isOn } = {}) =>
    `<button type="button" class="btn ${isFirst ? 'is-first' : ''} ${isOn ? 'is-on' : ''}" data-action="${action}" data-id="${id}"${isOn !== undefined ? ` aria-pressed="${Boolean(isOn)}"` : ''} title="${label} (${escapeHtml(key)})">${iconSvg(icon, 16)}<span>${label}</span></button>`;

  if (item.kind === 'mail' && state.isServerMode) return renderMailCommands(state, item, act);

  const isDone = item.status === 'done';
  const isLater = item.status === 'later';
  const isWork = item.kind === 'mail' || item.kind === 'event';
  const done = act('done', 'check', isDone ? 'Restore' : 'Done', shortcutLabelOf(state.shortcuts, 'done'), { isFirst: isWork });
  const save = `<button type="button" class="btn ${item.saved ? 'is-saved-on' : ''}" data-action="save" data-id="${id}" aria-pressed="${Boolean(item.saved)}" title="${item.saved ? 'Saved' : 'Save'} (${k('save')})">${iconSvg('saved', 16)}<span>${item.saved ? 'Saved' : 'Save'}</span></button>`;
  const later = act('later', 'later', isLater ? 'Not later' : 'Later', shortcutLabelOf(state.shortcuts, 'later'), { isOn: isLater });
  const feed = isFeedItem(item);
  return `
    <div class="commands tone-${TONES[item.kind] || 'world'}" role="toolbar" aria-label="Actions for this item">
      <div class="commands-strip">
        ${item.private ? `<button type="button" class="private-pill" data-action="open-menu" data-menu="private" data-id="${id}" aria-haspopup="menu">${iconSvg('lock', 15)}<span>Private</span></button>` : ''}
        ${feed ? save + renderReaderQuickActions(state, item, 'btn', { wishes: false }) : isWork ? done + later + save + renderPinButton(state, item) : item.kind === 'note' ? renderPinButton(state, item) + done : save + later + done + renderPinButton(state, item)}
        ${summaryButton(state, item, { cls: 'btn' })}
        ${focusButton(state, item, 'btn')}
        ${feed ? '' : renderNoteButton(state, item)}
        ${feed ? '' : renderOriginal(item)}
      </div>
      <button type="button" class="btn is-dots" data-action="open-menu" data-menu="item" data-id="${id}"${state.felt?.[item.id] ? ' data-felt' : ''} aria-haspopup="menu" aria-label="More actions" title="More actions">${iconSvg('dots', 17)}</button>
      ${feed ? renderOriginal(item) : ''}
    </div>`;
}

/** Pin to Brief button for the reader bar (stays on one line; Add to today’s Brief lives in “…” and on ⇧B). */
export function renderPinButton(state, item) {
  if (state.isReadOnly || !(state.items || []).some((one) => one.id === item.id)) return '';
  const id = escapeHtml(item.id);
  const pinKey = escapeHtml(shortcutLabelOf(state.shortcuts, 'pin'));
  return `<button type="button" class="btn ${item.pinned ? 'is-on' : ''}" data-action="pin" data-id="${id}" aria-pressed="${Boolean(item.pinned)}" title="${item.pinned ? 'Unpin' : 'Pin to Brief'} (${pinKey})">${iconSvg('pin', 16)}<span>${item.pinned ? 'Pinned' : 'Pin'}</span></button>`;
}

/** Add to today’s Brief button (for Calendar event card; reader bar keeps Add in “…” and ⇧B). */
export function renderAddBriefButton(state, item) {
  if (state.isReadOnly || !(state.items || []).some((one) => one.id === item.id)) return '';
  const addedToday = isAddedToday(item);
  if (item.pinned || (!addedToday && isInBrief(state, item))) return '';
  const id = escapeHtml(item.id);
  const briefKey = escapeHtml(shortcutLabelOf(state.shortcuts, 'addToBrief'));
  return `<button type="button" class="btn ${addedToday ? 'is-on' : ''}" data-action="add-to-brief" data-id="${id}" aria-pressed="${addedToday}" title="${addedToday ? 'Remove from today’s Brief' : 'Add to today’s Brief'} (${briefKey})">${iconSvg('addBrief', 16)}<span>${addedToday ? 'In today’s Brief' : 'Add to today'}</span></button>`;
}

/** Pin to Brief and Add to today’s Brief buttons together (used on the Calendar event card). */
export function renderBriefButtons(state, item) {
  return renderPinButton(state, item) + renderAddBriefButton(state, item);
}

/** Never for something private. */
export const renderAskButton = (state, item) => (state.server?.ask && !item.private && !item.localLabel?.localOnly ? `<button type="button" class="btn is-voice" data-action="open-ask" data-id="${escapeHtml(item.id)}" title="Ask about this (${escapeHtml(shortcutLabelOf(state.shortcuts, 'ask'))})">${iconSvg('ask', 16)}<span>Ask</span></button>` : '');

/** Opening the original also tells Counterphase that it was worth reading, so it keeps this class. */
function renderOriginal(item) {
  if (!isFeedItem(item) || !isSafeExternalHref(item.sourceUrl)) return '';
  // A Grok summary links only to a real X post, and has its own controls for that: never to an address that only looks like X.
  if (isGrokX(item)) return '';
  return `<a class="btn source-link-pill" data-link-original href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Open original" title="Open original · ${escapeHtml(displayUrlHost(item.sourceUrl))}">${iconSvg('external', 16)}<span>Open original</span></a>`;
}
