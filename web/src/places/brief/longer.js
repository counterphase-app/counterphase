/**
 * "Summarise" or "Longer", and "Ask", on a Brief card: the summary card's, without leaving the Brief. An item with no
 * summary yet offers Summarise, which asks for the short one; with one it offers Longer. Each summary is the
 * reader's own, asked for on the same route with the same private rules, and only by the person's press. Ask is the
 * summary card's action ('summary-ask'). The Brief edition is not part of this.
 */
import { longerParagraphs, writtenSummary } from '../../reader/aiSummary.js';
import { canShowSummary, summaryIsPrivate } from '../../reader/openedSummary.js';
import { summaryProblem } from '../../reader/summaryStatus.js';
import { canAskAbout } from '../ask/dock.js';
import { AI_BARS, aiMark } from '../../shared/aiMark.js';
import { escapeHtml } from '../../shared/html.js';
import { isSocialPost } from '../../shared/socialSummary.js';
import { focusSoon } from '../../shared/focusSoon.js';

const PENDING = ['waiting', 'working'];
/** Under this a mail has no more to say than its short line (the server's own measure of a short mail). */
const SHORT_MAIL_CHARS = 400;
const WHY = {
  paused: 'Summaries are paused for now.',
  off: 'Summaries need an AI. Choose one in Settings.',
  none: 'There is too little text to summarise.',
  private: 'Private: not sent to the AI.',
  unavailable: 'This item cannot be summarised here.',
};

const oneOf = (state, id) => state.briefSummaries?.[id];

export const hasSummary = (state, item) => Boolean(item.contextSummary?.text || writtenSummary(state, item));
export const lengthLabel = (state, item) => (hasSummary(state, item) ? 'Longer' : 'Summarise');

/** Is there a summary, or a longer one, to offer at all: an AI, a public item, and enough text for it. */
export function canLonger(state, item) {
  if (!state.isServerMode || state.isReadOnly || !canShowSummary(item) || summaryIsPrivate(item)) return false;
  if (!state.server?.ai || ['none', 'unsupported', 'off'].includes(state.server.ai.state)) return false;
  // The AI has said there is nothing more: not offered again.
  const one = oneOf(state, item.id);
  if (one && (!one.isOpen || one.isShort) && one.state === 'none') return false;
  if (item.contextSummary?.text) return true;
  // The list of items leaves most texts out, and says of a mail only whether it is short.
  if (item.kind === 'mail') return item.bodyOmitted ? !item.isShortText : String(item.body || item.excerpt || '').trim().length >= SHORT_MAIL_CHARS;
  // An article's page may hold more than the feed gave.
  return Boolean(item.bodyOmitted || String(item.body || item.excerpt || '').trim() || (item.kind === 'reading' && item.sourceUrl));
}

/** The longer summary is open. A short one being written is not: there is nothing to make shorter. */
export const isLongerOpen = (state, id) => Boolean(oneOf(state, id)?.isOpen && !oneOf(state, id).isShort);
export { canAskAbout };

/** The same two in a card's "…" menu, where the card has no room for the buttons. */
export function cardMenuEntries(store, item) {
  const state = store.getState();
  return [
    canLonger(state, item) && (isLongerOpen(state, item.id)
      ? { label: 'Shorter summary', icon: 'up', act: () => hideLonger(store, item.id) }
      : { label: hasSummary(state, item) ? 'Longer summary' : 'Summarise', icon: 'summary', act: () => void showLonger(store, item.id) }),
    canAskAbout(state, item) && { label: 'Ask', icon: 'ask', act: () => { store.openAsk(item.id, { isNew: true }); focusSoon(document, '#ask-input'); } },
  ].filter(Boolean);
}

/**
 * The summary as it stands on the card: the words, that they are being written, or why there are none. A short one is
 * shown by the card's own line; `showsShort` is for a card without such a line.
 */
export function renderLonger(state, item, { showsShort = false } = {}) {
  const one = oneOf(state, item.id);
  if (!one?.isOpen || summaryIsPrivate(item)) return '';
  const detail = item.contextSummary;
  if (detail?.text) {
    const points = (detail.points || []).slice(0, 5);
    return `${longerParagraphs(detail.text, 'bd-long-text', `${aiMark()} `)}${points.length ? `<ul class="bd-long-points">${points.map((point) => `<li dir="auto">${escapeHtml(point)}</li>`).join('')}</ul>` : ''}`;
  }
  const short = one.isShort ? writtenSummary(state, item) : '';
  if (short) return showsShort ? `<p class="bd-long-text" dir="auto">${aiMark()} ${escapeHtml(short)}</p>` : '';
  if (PENDING.includes(one.state)) return `<p class="bd-long-note ai-writing" role="status"><span class="ai-pulse">${AI_BARS}</span><span>Writing…</span></p>`;
  const why = one.message || summaryProblem(item, { ...one, detail: !one.isShort }) || WHY[one.state] || (one.isShort ? 'A summary could not be written.' : 'A longer summary could not be written.');
  return `<p class="bd-long-note" role="status">${escapeHtml(why)}</p>`;
}

/** The block on a card, with its own way back and Ask: they are in sight while it is open. */
export function renderLongerBlock(state, item, options) {
  const words = renderLonger(state, item, options);
  if (!words) return '';
  const id = escapeHtml(item.id);
  const button = (action, label) => `<button type="button" class="bchip" data-action="${action}" data-id="${id}">${label}</button>`;
  return `<div class="bd-long" data-key="bdl-${id}">${words}<div class="bd-long-acts">${button('brief-item-shorter', oneOf(state, item.id).isShort ? 'Close' : 'Shorter')}${canAskAbout(state, item) ? button('summary-ask', 'Ask') : ''}</div></div>`;
}

/** What each card's request is doing, so that Shorter ends it and an older answer changes nothing. */
const runs = new Map();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function showLonger(store, id, { repeatMs = 1500 } = {}) {
  const state = store.getState();
  const item = state.items.find((one) => one.id === id);
  if (!item || !canLonger(state, item) || runs.has(id)) return;
  if (item.contextSummary?.text) return store.setBriefSummary(id, { isOpen: true, state: 'done' });
  // A viewer for each card, so that two cards do not take each other's place, nor the reader's.
  const run = { viewer: `brief-${crypto.randomUUID()}` };
  runs.set(id, run);
  const isCurrent = () => runs.get(id) === run;
  // With no summary yet, the short one is asked for. A post's only summary is the other one.
  const isShort = !hasSummary(state, item) && !isSocialPost(item);
  const show = (answer) => store.setBriefSummary(id, { isOpen: true, ...(isShort ? { isShort } : {}), ...answer });
  const ask = (retry) => store.askBriefSummary(id, run.viewer, retry, !isShort);
  show({ state: 'waiting' });
  let answer = await ask(true);
  while (isCurrent() && PENDING.includes(answer.state)) {
    show(answer);
    await pause(repeatMs);
    if (isCurrent()) answer = await ask(false);
  }
  if (!isCurrent()) return;
  if (answer.state === 'done') await store.syncServer();
  if (!isCurrent()) return;
  runs.delete(id);
  show(answer);
}

export function hideLonger(store, id) {
  const run = runs.get(id);
  runs.delete(id);
  if (run) void store.askBriefSummary(null, run.viewer, false);
  const one = store.getState().briefSummaries?.[id];
  if (one) store.setBriefSummary(id, { ...one, isOpen: false });
}
