import { generalFor, hasAi, suggestionsFor } from './words.js';
import { escapeHtml } from '../../shared/html.js';
import { DICTATE_KEY } from '../../shared/dictation/mic.js';
import { iconSvg } from '../../shared/icons.js';
import { keyCap } from '../../shared/shortcuts.js';

export const canAskAbout = (state, item) =>
  Boolean(state.server?.ask && !state.isReadOnly && !item.private && !item.localLabel?.localOnly);

/**
 * The suggested questions for one item. Under the item they are chips above the box: two that Intelligence wrote for it
 * and one of its kind, the rest behind “More” (`isAll` when that was pressed). In the Ask panel (`where` 'ask-example')
 * they are the examples under “Ask about this”, only the written ones.
 */
export function renderSuggestions(item, where = 'reader', asks = suggestionsFor(item), isAll = false) {
  const text = (one) => escapeHtml(one);
  if (where === 'ask-example') return asks.map((one) => `<button type="button" class="ask-example" data-action="ask-example" data-text="${text(one)}">${text(one)}</button>`).join('');
  const general = generalFor(item);
  // Without fixed ones there is nothing to hold back.
  const first = general.length ? [...asks.slice(0, 2), general[0]] : asks;
  const rest = general.length ? [...asks.slice(2), ...general.slice(1)] : [];
  if (!first.length) return '';
  const id = escapeHtml(item.id);
  const chips = (isAll ? [...first, ...rest] : first).map((one) =>
    `<button type="button" class="qs alt" data-action="ask-suggestion" data-id="${id}" data-text="${text(one)}">${iconSvg('ask', 15)}${text(one)}</button>`).join('');
  const more = !isAll && rest.length ? `<button type="button" class="qs alt" data-action="ask-more" data-id="${id}" aria-expanded="false">More</button>` : '';
  return `<div class="qrow w ask-ideas" role="group" aria-label="Suggestions for this item">${chips}${more}</div>`;
}

/** The chips under this item, as they stand now. */
export const renderItemSuggestions = (state, item) => renderSuggestions(item, 'reader', suggestionsFor(item), state.askMore === item.id);

/** The Ask bar as one small button in the middle, with the microphone. The content has the rest of the room. */
function renderAskPill(state, item) {
  const id = escapeHtml(item.id);
  const open = `data-action="ask-bar-open" data-id="${id}" aria-expanded="false"`;
  return `<div class="ask-pill" role="group" aria-label="Ask">
    <button type="button" class="ask-pill-open" ${open}>${iconSvg('ask', 17)}<span>Ask</span></button>
    ${hasAi(state) ? `<button type="button" class="ask-pill-mic" ${open} data-dictate-ask aria-label="Dictate a question" title="Dictate a question">${iconSvg('mic', 17)}</button>` : ''}</div>`;
}

/** An answer about this item is being written or shown beside it, so its bar stays. */
export function isAnswering(state, item) {
  const { ask, panel } = state;
  if (!ask?.id && !ask?.isSending) return false;
  const isAbout = ask.added?.some(({ id }) => id === item.id) || ask.list?.some(({ id, about }) => id === ask.id && about === item.id);
  return Boolean(isAbout && (ask.isSending || ask.conversation?.isWorking || panel?.isOpen && panel.tab === 'ask' && ask.conversation?.turns?.length));
}

/** An answer keeps the bar open, whatever the person chose. */
export const isAskMinimised = (state, item) => state.askBarOpen === false && !isAnswering(state, item);

export const renderAskFold = (state, item) => (isAnswering(state, item) ? ''
  : `<button type="button" class="ib ask-fold" data-action="ask-bar-close" data-id="${escapeHtml(item.id)}" aria-expanded="true" aria-label="Minimise Ask" title="Minimise (Esc)">${iconSvg('down', 18)}</button>`);

export function renderReaderAskDock(state, item) {
  if (!canAskAbout(state, item)) return '';
  if (isAskMinimised(state, item)) return renderAskPill(state, item);
  const id = escapeHtml(item.id);
  const open = `data-action="open-ask" data-id="${id}"`;
  const hint = 'Ask about this, or say what to do';
  return `${hasAi(state) ? renderItemSuggestions(state, item) : ''}<form class="cmp" id="reader-ask-form" data-id="${id}">
<button type="button" class="ib mob" aria-label="Open Ask" style="margin-left: -10px;" ${open}><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24"><path d="M4 5h16v11H11l-5 4v-4H4z"></path></svg></button><textarea rows="1" aria-label="${hint}" placeholder="${hint}" maxlength="4000" data-draft="reader-ask:${id}" enterkeyhint="send"></textarea>
${hasAi(state) ? `<button type="button" class="ib" data-mic aria-label="Dictate" aria-pressed="false" title="Dictate (${keyCap(DICTATE_KEY)})">${iconSvg('mic', 19)}</button>` : ''}${renderAskFold(state, item)}
<button type="submit" class="b p" aria-label="Send question">${iconSvg('up', 19)}</button></form>`;
}

/** Both controls open Ask with this item. Only a person's microphone click starts dictation. */
export function renderAskDock(state, item) {
  if (isAskMinimised(state, item)) return renderAskPill(state, item);
  const id = escapeHtml(item.id);
  return `<div class="reply-dock-field">
    <button type="button" class="btn" data-action="open-ask" data-id="${id}"><span>Ask about this, or say what to do</span></button>
    ${hasAi(state) ? `<button type="button" class="mic" data-action="open-ask" data-id="${id}" data-dictate-ask aria-label="Dictate a question" title="Dictate a question">${iconSvg('mic', 16)}</button>` : ''}${renderAskFold(state, item)}
  </div>`;
}
