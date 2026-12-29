import { profileRecovery, renderRecovery } from '../../frame/profile.js';
/** The Ask view of the side panel. The same parts are the sheet on a phone and the wide view. */
import { renderContext, contextButtons, contextSource } from './context.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { renderMic } from '../../shared/dictation/mic.js';
import { PRIVATE_LINE } from '../../shared/privacy.js';
import { GETTING_STARTED_WORDS } from '../brief/gettingStartedWords.js';
import { goneWords, heldWords, renderTurn } from './answer.js';
import { openItem, isDropped, seenNow, sourcesOf } from './screen.js';
import { examplesFor, hasAi, kindName } from './words.js';
import { renderSuggestions } from './dock.js';

/** A dot beside the name of the tab: an answer is on its way, or came while the person was elsewhere. */
export function askAttention({ ask, server }) {
  // What was said to the bar is shown in the bar: the Ask tab gets no dot for it.
  const isBusy = !ask.isFromBar && (ask.conversation?.isWorking || (!ask.conversation && server.ask?.working > 0));
  return isBusy ? 'Your agent is working' : ask.hasNews ? 'There is an answer' : '';
}

export function renderAskDot(state) {
  const attention = askAttention(state);
  if (!attention) return '';
  return `<i class="ask-dot ${attention === 'Your agent is working' ? 'is-busy' : ''}"></i><span class="sr-only">, ${attention.toLowerCase()}</span>`;
}

/** Update the persistent live region only when a new answer finishes or the status is cleared. */
export function syncAskCompletion(status, ask, previous) {
  const last = ask.conversation?.turns.at(-1);
  const before = previous?.conversation?.turns.at(-1);
  const justFinished = last?.state === 'done'
    && ((before?.id === last.id && before.state === 'working') || previous?.awaits === last.id);
  if (justFinished && !ask.isFromBar) status.textContent = 'Your answer is ready.';
  else if (status.textContent && (ask.id !== previous?.id || ask.isSending || last?.id !== before?.id)) status.textContent = '';
}

export function renderAskHead(state) {
  if (state.ask.context && !state.ask.context.chat) return '';
  const { ask } = state;
  const back = openItem(state) ? 'Back to item' : 'Back to page';
  const title = ask.conversation?.title || 'New conversation';
  return `
    <div class="ask-head">
      <button type="button" class="ask-title" data-action="open-menu" data-menu="conversations" aria-haspopup="menu" aria-label="Conversations. Open now: ${escapeHtml(title)}"><span>${escapeHtml(title)}</span>${iconSvg('down', 14)}</button>
      <button type="button" class="icon-btn" data-action="ask-new" aria-label="New conversation" title="New conversation">${iconSvg('plus', 17)}</button>
      ${ask.id && !state.isReadOnly ? `<button type="button" class="icon-btn" data-action="ask-delete" aria-label="Delete this conversation" title="Delete this conversation">${iconSvg('trash', 16)}</button>` : ''}
      ${ask.isWide ? `<button type="button" class="btn ask-return" data-action="ask-return">${iconSvg('back', 14)}<span>${back}</span></button>` : ''}
      <button type="button" class="icon-btn" data-action="ask-grow" aria-pressed="${ask.isWide}" aria-label="${ask.isWide ? 'Make smaller' : 'Make larger'}" title="${ask.isWide ? 'Make smaller' : 'Make larger'}">${iconSvg('grow', 16)}</button>
    </div>`;
}

export function renderAsk(state) {
  if (state.ask.context && !state.ask.context.chat) return renderContext(state);
  const { ask } = state;
  const open = openItem(state);
  if (open?.private && (!ask.conversation || ask.conversation.about === open.id)) {
    return `<div class="panel-private">${iconSvg('lock', 22)}<b>${PRIVATE_LINE}</b></div>`;
  }
  const turns = ask.conversation?.turns || [];
  const issue = profileRecovery(state);
  const recovery = renderRecovery(issue);
  if (turns.length) return `${recovery}<div class="ask-conversation">${turns.map((turn, index) => renderTurn(turn, state, { isLast: index === turns.length - 1, hasRecovery: issue?.section === 'ai' })).join('')}${ask.context ? renderContext(state) : ''}</div>`;
  if (ask.id) return '<div class="ask-conversation"><p class="ask-opening" role="status">Opening…</p></div>';
  if (recovery) return recovery;
  if (!hasAi(state)) return renderNoAi(state);
  return renderStart(state);
}

function renderStart(state) {
  const { ask } = state;
  if (ask.prompt) {
    return `
      <div class="ask-start">
        <h2 class="ask-prompt">${escapeHtml(ask.prompt)}</h2>
        <p>Write a task below and your agent can add it to your Brief.</p>
      </div>`;
  }
  const { item, list } = seenNow(state);
  const [first, ...others] = sourcesOf(state);
  const about = ask.results ? `${ask.results.ids.length} results for ${ask.results.label}` : first ? first.title : item ? item.title : '';
  const one = others.length || ask.results ? null : first ? state.items.find(({ id }) => id === first.id) || (item?.id === first.id ? item : first) : item;
  const examples = ask.results ? (ask.results.ids.length > 1 ? ['What do these have in common?'] : [])
    : one ? examplesFor(one) : others.length ? [] : examplesFor(null, list, state);
  // Intelligence is writing suggestions for this item: the quiet working line, never a question for any item.
  const isReading = one && !examples.length && ask.ideasWait?.id === one.id && ask.ideasWait.state === 'working';
  return `
    <div class="ask-start">
      <h2>${others.length || ask.results ? 'Ask about these' : about ? 'Ask about this' : 'Ask anything'}</h2>
      <p>${about ? escapeHtml(about) : 'About your mail, feed, calendar and notes. Your agent can also sort, save and filter for you.'}</p>
      ${one && !ask.results ? renderSuggestions(one, 'ask-example', examples) : examples.map((text) => `<button type="button" class="ask-example" data-action="ask-example" data-text="${escapeHtml(text)}">${escapeHtml(text)}</button>`).join('')}
      ${isReading ? '<p class="ask-reading" role="status">Reading…</p>' : ''}
    </div>`;
}

const AWAY = { off: ['Your AI is paused.', 'Switch it on to ask something.'], none: ['Connect your AI first.', 'Counterphase asks the one that you already have.'] };
function renderNoAi({ server }) {
  const [title, note] = AWAY[server.ai?.state] || AWAY.none;
  return `<div class="ask-start"><h2>${title}</h2><p>${note}</p><button type="button" class="btn is-first" data-action="open-ai">AI settings</button></div>`;
}

/** “this mail and the list”. It changes while the person moves. */
export function describeSeen(state) {
  const { item, list, passage } = seenNow(state);
  return [passage && 'the selected text', item && `this ${kindName(item)}`, !passage && list && (state.ask.results ? 'these results' : 'the list')].filter(Boolean);
}

function renderSeen(state) {
  const { ask } = state;
  const seen = describeSeen(state);
  const words = !ask.seesScreen ? 'Ask can’t see your screen' : seen.length ? `Ask can read: ${seen.join(' and ')}` : `Ask can see that you are in ${state.place.label}`;
  return `<button type="button" class="ask-eye ${ask.seesScreen ? '' : 'is-off'}" data-action="ask-eye" aria-haspopup="dialog">${iconSvg('eye', 16)}<span>${words}</span></button>`;
}

const chip = ({ id, title, icon, action, name = title }) => `
  <span class="ask-chip" data-key="chip-${escapeHtml(id)}" title="${escapeHtml(title)}">${iconSvg(icon, 14)}<b>${escapeHtml(title)}</b><button type="button" data-action="${action}" data-id="${escapeHtml(id)}" aria-label="Don’t include ${escapeHtml(name)}" title="Don’t include in the next question">${iconSvg('close', 12)}</button></span>`;

function renderChips(state) {
  const { ask } = state;
  const sources = sourcesOf(state);
  const seenItem = seenNow(state).item;
  const item = openItem(state);
  // One chip per distinct item: when the open screen item is already attached, show it once.
  const openOnly = seenItem && !sources.some(({ id }) => id === seenItem.id) ? seenItem : null;
  // What the person opens later can be attached to stay with the conversation, or re-added after removing.
  const canAdd = item && !item.private && !item.localLabel?.localOnly && !sources.some(({ id }) => id === item.id) && (ask.id || !ask.seesScreen || isDropped(ask, item.id));
  const chips = [
    ...(ask.results ? [chip({ id: 'results', title: `${ask.results.ids.length} results for ${ask.results.label}`, icon: 'search', action: 'ask-drop-results' })] : []),
    ...(ask.passage ? [chip({ id: 'passage', title: `“${ask.passage.text.replace(/\s+/g, ' ').slice(0, 60)}”`, icon: 'marker', action: 'ask-drop-passage', name: 'the selected text' })] : []),
    ...sources.map(({ id, title, kind }) => chip({ id, title, icon: kind, action: 'ask-drop' })),
    ...(openOnly ? [chip({ id: openOnly.id, title: openOnly.title, icon: openOnly.kind, action: 'ask-drop-open' })] : []),
    ...(canAdd ? [`<button type="button" class="ask-chip is-add" data-action="ask-add" data-id="${escapeHtml(item.id)}" title="${escapeHtml(item.title)}">${iconSvg('plus', 13)}Add this ${kindName(item)}</button>`] : []),
  ];
  return chips.length ? `<div class="ask-chips">${chips.join('')}</div>` : '';
}

/** The answer that fell back says so itself, so the composer need not. */
const turnSays = (ask) => ask.conversation?.turns.at(-1)?.gone === ask.models.gone;

/** The model of this conversation, by its short name. It opens the list of the others. */
function renderModel({ models }) {
  const { name } = models?.current || {};
  if (!name) return '';
  return `<button type="button" class="ask-model" data-action="ask-model" aria-haspopup="menu" aria-label="Model: ${escapeHtml(name)}" title="Choose the model for this conversation"><span>${escapeHtml(name)}</span>${iconSvg('down', 12)}</button>`;
}

export function renderAskFoot(state) {
  if (state.ask.context && !state.ask.context.chat) return '';
  const { ask } = state;
  if (!hasAi(state)) return '';
  const open = openItem(state);
  if (open?.private) {
    if (!ask.conversation || ask.conversation.about === open.id) return '';
    return `<div class="ask-foot"><p class="ask-locked">${iconSvg('lock', 18)}<span>${PRIVATE_LINE}</span></p></div>`;
  }
  const isWorking = Boolean(ask.conversation?.isWorking || ask.conversation?.turns.some(({ state }) => state === 'held'));
  const hasSources = sourcesOf(state).length > 0 || Boolean(ask.results);
  const hint = ask.conversation ? 'Ask more, or say what to change' : 'Ask, or say what to change';
  const note = ask.isLost ? 'Counterphase lost its connection. Reconnecting…' : ask.problem;
  return `
    <div class="ask-foot">
      ${note ? `<p class="ask-problem" role="alert">${escapeHtml(note)}</p>` : ''}
      ${ask.models?.gone && !turnSays(ask) ? `<p class="ask-line" role="status">${escapeHtml(ask.models.isHeld ? heldWords(ask.models.gone) : goneWords(ask.models.gone))}</p>` : ''}
      ${renderSeen(state)}
      ${renderChips(state)}
      ${!ask.context && ask.added.length && !isWorking ? contextButtons(state,contextSource(state,ask.added.at(-1).id)) : ''}
      ${ask.exampleLabel ? `<p class="ask-example-label">${escapeHtml(GETTING_STARTED_WORDS.askExampleLabel)}</p>` : ''}
      <form class="ask-box" id="ask-form">
        <textarea id="ask-input" rows="1" maxlength="4000" placeholder="${hint}" aria-label="Ask your agent" data-draft="ask:${escapeHtml(ask.id)}" enterkeyhint="send"></textarea>
        ${renderMic()}
        <button type="submit" class="ask-send" aria-label="Send" ${isWorking || ask.isSending ? 'disabled' : ''}>${iconSvg('up', 17)}</button>
      </form>
      <div class="ask-modes">
        ${renderModel(ask)}
        <button type="button" data-action="ask-guard" aria-haspopup="dialog">${iconSvg('shield', 14)}Guarded</button>
        ${hasSources ? `<button type="button" class="${ask.isOnly ? 'is-on' : ''}" data-action="ask-only" aria-pressed="${ask.isOnly}">${ask.isOnly ? iconSvg('check', 13) : ''}Only these sources</button>` : ''}
      </div>
    </div>`;
}
